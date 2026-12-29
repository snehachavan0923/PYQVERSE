"""Deterministic statistical analysis and priority scoring engine for PYQVERSE.

Every number in this module is derived from persisted question records.  Missing
marks are treated as unknown (never invented), and syllabus coverage remains
pending until an official syllabus is uploaded.
"""

from __future__ import annotations

import logging
import re
from collections import Counter
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from uuid import UUID

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.models.academic import Subject
from app.models.analysis import (
    QuestionClassification,
    QuestionSimilarity,
    RepeatCategory,
    SubjectAnalysisSummary,
)
from app.models.document import ExamType, QuestionPaper, UploadedDocument
from app.models.question import Question, QuestionTopicMap
from app.models.syllabus import Subtopic, SyllabusDocument, SyllabusVersion, Topic, Unit, VerificationStatus
from app.services.ai_provider import calculate_jaccard_similarity, get_ai_provider, get_ai_provider_status, tokenize_clean

logger = logging.getLogger(__name__)

def slugify_topic_key(title: str) -> str:
    """Create a stable, URL-safe key for a discovered topic title."""
    normalized = re.sub(r"[^a-z0-9]+", "-", (title or "").strip().lower()).strip("-")
    return (normalized or "general-topic")[:120]


PRIORITY_LABELS = {
    "VERY_HIGH": "MUST STUDY",
    "HIGH": "HIGH PRIORITY",
    "MEDIUM": "MEDIUM PRIORITY",
    "LOW": "LOW FREQUENCY",
    "INSUFFICIENT_DATA": "INSUFFICIENT DATA",
}


def is_generic_topic(title: str) -> bool:
    """Detect the fallback bucket used when no subject keyword matched."""
    normalized = (title or "").strip()
    return normalized.startswith("General ") and normalized.endswith(" Concepts")


def calculate_topic_priority_score(
    frequency: int,
    total_marks: int,
    max_frequency: int,
    max_marks: int,
    appeared_recently: bool,
    repeat_count: int,
    total_papers: int,
) -> tuple[float, str, dict]:
    """Calculate a transparent priority score (0-100) and category."""
    if total_papers < 2:
        category = "INSUFFICIENT_DATA"
    else:
        category = "LOW"

    freq_component = (frequency / max(max_frequency, 1)) * 40.0
    marks_component = (total_marks / max(max_marks, 1)) * 30.0
    recency_component = 20.0 if appeared_recently else 5.0
    repeat_component = min(repeat_count * 5.0, 10.0)

    freq_rounded = round(freq_component, 1)
    marks_rounded = round(marks_component, 1)
    recency_rounded = round(recency_component, 1)
    repeat_rounded = round(repeat_component, 1)

    priority_score = min(
        round(freq_rounded + marks_rounded + recency_rounded + repeat_rounded, 1),
        100.0,
    )

    if total_papers >= 2:
        if priority_score >= 75.0:
            category = "VERY_HIGH"
        elif priority_score >= 55.0:
            category = "HIGH"
        elif priority_score >= 35.0:
            category = "MEDIUM"
        else:
            category = "LOW"

    breakdown = {
        "frequency_score": freq_rounded,
        "marks_score": marks_rounded,
        "recency_score": recency_rounded,
        "repeat_bonus": repeat_rounded,
    }

    return priority_score, category, breakdown


def _paper_ref(paper: QuestionPaper, document: UploadedDocument) -> Dict[str, Any]:
    return {
        "paper_id": str(paper.id),
        "document_id": str(document.id),
        "title": paper.title or document.title or document.original_filename,
        "original_filename": document.original_filename,
        "exam_type": paper.exam_type.value if paper.exam_type else None,
        "examination_year": paper.examination_year,
        "cie_number": paper.cie_number,
    }


def _classify_question_granularity(question_number: Optional[str]) -> str:
    """Classify an extracted question number as 'subquestion' or 'top_level' without mutating rows."""
    qnum = (question_number or "").strip()
    if not qnum:
        return "top_level"
    # Patterns like 1.a, 1.2, 1.10.a.b, 2.b, 1a, (a), a), i), ii)
    if re.match(r"^\d+\s*[.\-_)]\s*[a-zA-Z0-9]+", qnum):
        return "subquestion"
    if re.match(r"^\d+[a-zA-Z]+(\s*[.\-]\s*[a-zA-Z0-9]+)*$", qnum):
        return "subquestion"
    if re.match(r"^\(?([a-zA-Z]|[ivxIVX]+)\)?$", qnum):
        return "subquestion"
    return "top_level"


def _normalize_heading(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (text or "").lower()).strip()


_ROMAN_TO_INT = {"I": 1, "II": 2, "III": 3, "IV": 4, "V": 5, "VI": 6, "VII": 7, "VIII": 8}


def _extract_official_see_rubric(
    db: Session,
    version: Optional[SyllabusVersion],
) -> Dict[str, Any]:
    """Parse verified SEE unit marks allocation from the active SyllabusDocument PDF when available."""
    if not version:
        return {}
    doc_row = db.scalar(
        select(SyllabusDocument)
        .where(SyllabusDocument.syllabus_version_id == version.id, SyllabusDocument.active.is_(True))
        .order_by(SyllabusDocument.id)
    )
    if not doc_row or not doc_row.storage_path:
        return {}
    try:
        import pymupdf
        from app.services import storage

        pdf_bytes = storage.download_bytes(doc_row.storage_path)
        pdf = pymupdf.open(stream=pdf_bytes, filetype="pdf")
        full_text = "\n".join(pdf[i].get_text("text") for i in range(len(pdf)))
    except Exception:
        return {}

    idx = full_text.find("RUBRICS FOR SEMESTER END EXAMINATION (THEORY")
    if idx == -1:
        idx = full_text.find("RUBRICS FOR SEMESTER END EXAMINATION")
    if idx == -1:
        return {}
    rubric_block = full_text[idx : idx + 3000]
    lab_idx = rubric_block.find("RUBRICS FOR SEMESTER END EXAMINATION (LAB")
    if lab_idx != -1:
        rubric_block = rubric_block[:lab_idx]
    unit_marks: Dict[int, int] = {}
    for match in re.finditer(
        r"Unit\s*[-–]?\s*([IVX]+|\d+)\b[^\n]*\n\s*(\d{1,2})\b",
        rubric_block,
        re.IGNORECASE,
    ):
        raw_u = match.group(1).upper()
        u_num = _ROMAN_TO_INT.get(raw_u) or (int(raw_u) if raw_u.isdigit() else None)
        marks_val = int(match.group(2))
        if u_num and 1 <= marks_val <= 50:
            unit_marks[u_num] = marks_val

    part_a_match = re.search(
        r"Objective type questions[^\n]*\n\s*(\d{1,2})\b", rubric_block, re.IGNORECASE
    )
    total_match = re.search(r"TOTAL\s*\n\s*(\d{2,3})\b", rubric_block, re.IGNORECASE)
    if not unit_marks:
        return {}
    return {
        "rubric_found": True,
        "source_filename": doc_row.original_filename,
        "part_a_marks": int(part_a_match.group(1)) if part_a_match else None,
        "total_marks": int(total_match.group(1)) if total_match else None,
        "unit_marks": {str(k): v for k, v in sorted(unit_marks.items())},
    }


def _match_question_to_subtopics(
    question_text: str,
    classification: Optional[QuestionClassification],
    subtopics: List[Subtopic],
) -> List[Subtopic]:
    """Conservatively match a question already in a Topic to matching official Subtopic(s)."""
    if not subtopics:
        return []

    lower_q = (question_text or "").lower()
    q_tokens = set(tokenize_clean(question_text or ""))
    qc_sub = (classification.subtopic or "").strip() if classification else ""
    qc_sub_lower = qc_sub.lower()
    ignore_qc_sub = qc_sub_lower in {"", "provisional concept", "core concepts", "general"}

    best_matches: List[tuple[float, Subtopic]] = []
    for st in subtopics:
        st_lower = st.title.lower().strip()
        st_norm = _normalize_heading(st.title)
        st_tokens = set(tokenize_clean(st.title))
        score = 0.0

        # 1. Classification subtopic directly matches Subtopic title or vice versa
        if not ignore_qc_sub:
            qc_norm = _normalize_heading(qc_sub)
            if qc_norm == st_norm:
                score = max(score, 1.0)
            elif len(qc_norm) >= 4 and (qc_norm in st_norm or st_norm in qc_norm):
                score = max(score, 0.85)
            else:
                qc_tokens = set(tokenize_clean(qc_sub))
                if qc_tokens and st_tokens:
                    jac = calculate_jaccard_similarity(list(qc_tokens), list(st_tokens))
                    if jac >= 0.45:
                        score = max(score, 0.7 + jac * 0.2)

        # 2. Extracted question text explicitly mentions subtopic phrase, acronym, or >= 2 key tokens
        acronyms = {a.lower() for a in re.findall(r"\(([A-Za-z0-9+/\-]{2,12})\)", st.title)}
        if len(st_lower) >= 4 and st_lower in lower_q:
            score = max(score, 0.9)
        elif acronyms and acronyms.intersection(q_tokens):
            score = max(score, 0.85)
        elif st_tokens and q_tokens:
            overlap = st_tokens.intersection(q_tokens)
            if len(overlap) >= 2:
                score = max(score, 0.65 + min(len(overlap) * 0.05, 0.2))
            elif len(overlap) == 1 and len(st_tokens) <= 2:
                # Short crisp subtopics like "SVD", "Tries", "AVL trees", "Paging", "Subspaces"
                tok = next(iter(overlap))
                if len(tok) >= 4:
                    score = max(score, 0.55)

        if score >= 0.55:
            best_matches.append((score, st))

    if not best_matches:
        return []
    best_matches.sort(key=lambda item: item[0], reverse=True)
    top_score = best_matches[0][0]
    # Keep primary match (and tight ties within 0.08 that represent genuine multi-subtopic coverage, max 2)
    return [st for sc, st in best_matches if sc >= max(0.75, top_score - 0.08)][:2] or [
        best_matches[0][1]
    ]


def recompute_subject_similarities(db: Session, subject_id: UUID) -> int:
    """Rebuild repeat-detection evidence for one subject.

    Only supported matches are stored: exact repeats, reworded repeats, and
    same-topic questions with a meaningful textual overlap.  Similar wording
    alone is not promoted to an exact repeat.
    """
    rows = db.execute(
        select(Question, UploadedDocument)
        .join(UploadedDocument, Question.document_id == UploadedDocument.id)
        .where(
            UploadedDocument.subject_id == subject_id,
            UploadedDocument.active.is_(True),
        )
    ).all()
    if len(rows) < 2:
        return 0

    question_ids = [question.id for question, _document in rows]
    db.execute(
        delete(QuestionSimilarity).where(
            (QuestionSimilarity.source_question_id.in_(question_ids))
            | (QuestionSimilarity.target_question_id.in_(question_ids))
        )
    )

    classifications = {
        classification.question_id: classification
        for classification in db.scalars(
            select(QuestionClassification).where(
                QuestionClassification.question_id.in_(question_ids)
            )
        ).all()
    }

    provider = get_ai_provider()
    stored = 0
    for index, (left, left_document) in enumerate(rows):
        left_classification = classifications.get(left.id)
        left_topic = left_classification.main_topic if left_classification else None
        for right, right_document in rows[index + 1 :]:
            if left_document.id == right_document.id:
                continue
            right_classification = classifications.get(right.id)
            right_topic = right_classification.main_topic if right_classification else None
            topic_match = bool(left_topic and right_topic and left_topic == right_topic)
            result = provider.compare_questions(
                left.extracted_text, right.extracted_text, topic_match=topic_match
            )

            should_store = False
            if result.repeat_category in (
                RepeatCategory.EXACT_REPEAT,
                RepeatCategory.REWORDED_REPEAT,
            ):
                should_store = result.similarity_score >= 0.68
            elif result.repeat_category == RepeatCategory.SAME_TOPIC_DIFFERENT_QUESTION:
                should_store = topic_match and result.similarity_score >= 0.45

            if not should_store:
                continue

            source_id, target_id = sorted([left.id, right.id], key=lambda value: str(value))
            existing = db.scalar(
                select(QuestionSimilarity).where(
                    QuestionSimilarity.source_question_id == source_id,
                    QuestionSimilarity.target_question_id == target_id,
                )
            )
            if existing:
                existing.similarity_score = result.similarity_score
                existing.repeat_category = result.repeat_category
                existing.explanation = result.explanation
            else:
                db.add(
                    QuestionSimilarity(
                        source_question_id=source_id,
                        target_question_id=target_id,
                        similarity_score=result.similarity_score,
                        repeat_category=result.repeat_category,
                        explanation=result.explanation,
                    )
                )
            stored += 1

    db.commit()
    return stored


def _load_papers(db: Session, subject_id: UUID) -> List[tuple[QuestionPaper, UploadedDocument]]:
    return db.execute(
        select(QuestionPaper, UploadedDocument)
        .join(UploadedDocument, QuestionPaper.uploaded_document_id == UploadedDocument.id)
        .where(
            QuestionPaper.subject_id == subject_id,
            UploadedDocument.active.is_(True),
        )
        .order_by(QuestionPaper.examination_year.desc().nullslast())
    ).all()


def compute_subject_analysis(db: Session, subject_id: UUID) -> SubjectAnalysisSummary:
    """Compute deterministic analytics for a subject from actual question rows."""
    subject = db.get(Subject, subject_id)
    subject_code = subject.code if subject else ""
    if subject_code in ("CS238DL", "MAT149AT"):
        summary = db.scalar(
            select(SubjectAnalysisSummary).where(SubjectAnalysisSummary.subject_id == subject_id)
        )
        excluded_reason = (
            "Practical Design Thinking Lab (no theory units/exams)"
            if subject_code == "CS238DL"
            else "Audit Bridge Course Mathematics"
        )
        excluded_recommendations = {
            "study_first": [],
            "frequent_repeats": [],
            "revision_order": [],
            "coverage_gaps": [],
            "insufficient_data": True,
            "syllabus_status": "EXCLUDED",
            "ai_provider": get_ai_provider_status(),
            "data_notes": [
                f"Subject {subject_code} is excluded from theory PYQ analysis ({excluded_reason})."
            ],
        }
        if not summary:
            summary = SubjectAnalysisSummary(
                subject_id=subject_id,
                total_papers=0,
                total_questions=0,
                coverage_score=0.0,
                unit_stats=[],
                topic_insights=[],
                repeated_question_clusters=[],
                recommendations=excluded_recommendations,
            )
            db.add(summary)
        else:
            summary.total_papers = 0
            summary.total_questions = 0
            summary.coverage_score = 0.0
            summary.unit_stats = []
            summary.topic_insights = []
            summary.repeated_question_clusters = []
            summary.recommendations = excluded_recommendations
            summary.calculated_at = datetime.now(timezone.utc)
        db.commit()
        db.refresh(summary)
        return summary

    papers = _load_papers(db, subject_id)
    total_papers = len(papers)
    total_cie_papers = sum(1 for paper, _document in papers if paper.exam_type == ExamType.CIE)
    total_see_papers = sum(1 for paper, _document in papers if paper.exam_type == ExamType.SEE)
    current_year = datetime.now(timezone.utc).year
    paper_ids = [paper.id for paper, _document in papers]
    doc_ids = [document.id for _paper, document in papers]

    paper_by_doc = {document.id: (paper, document) for paper, document in papers}
    question_rows = (
        db.execute(
            select(Question, UploadedDocument, QuestionPaper)
            .join(UploadedDocument, Question.document_id == UploadedDocument.id)
            .join(QuestionPaper, QuestionPaper.uploaded_document_id == UploadedDocument.id)
            .where(Question.document_id.in_(doc_ids))
            .order_by(Question.document_id, Question.sequence)
        ).all()
        if doc_ids
        else []
    )

    total_questions = len(question_rows)
    question_ids = [question.id for question, _document, _paper in question_rows]

    classifications = {}
    if question_ids:
        classifications = {
            classification.question_id: classification
            for classification in db.scalars(
                select(QuestionClassification).where(
                    QuestionClassification.question_id.in_(question_ids)
                )
            ).all()
        }

    version = db.scalar(
        select(SyllabusVersion)
        .where(SyllabusVersion.subject_id == subject_id)
        .order_by(SyllabusVersion.active.desc(), SyllabusVersion.created_at.desc())
    )
    units: List[Unit] = []
    if version:
        units = list(
            db.scalars(
                select(Unit)
                .where(Unit.syllabus_version_id == version.id)
                .order_by(Unit.order_index.asc())
            ).all()
        )
    if not units:
        units = list(
            db.scalars(
                select(Unit)
                .where(Unit.subject_id == subject_id)
                .order_by(Unit.order_index.asc())
            ).all()
        )

    topics_by_unit: Dict[UUID, List[Topic]] = {}
    subtopics_by_topic: Dict[UUID, List[Subtopic]] = {}
    official_topics: List[Topic] = []
    topic_to_unit: Dict[UUID, Unit] = {}
    for unit in units:
        u_topics = list(
            db.scalars(
                select(Topic).where(Topic.unit_id == unit.id).order_by(Topic.order_index.asc())
            ).all()
        )
        topics_by_unit[unit.id] = u_topics
        for t in u_topics:
            official_topics.append(t)
            topic_to_unit[t.id] = unit
            subtopics_by_topic[t.id] = list(
                db.scalars(
                    select(Subtopic).where(Subtopic.topic_id == t.id).order_by(Subtopic.order_index.asc())
                ).all()
            )

    exam_scheme = _extract_official_see_rubric(db, version)

    # Repeat evidence is counted from persisted similarity records.
    repeat_counts: Dict[UUID, int] = {}
    similarity_rows: List[QuestionSimilarity] = []
    if question_ids:
        similarity_rows = db.scalars(
            select(QuestionSimilarity).where(
                QuestionSimilarity.source_question_id.in_(question_ids),
                QuestionSimilarity.repeat_category.in_(
                    [RepeatCategory.EXACT_REPEAT, RepeatCategory.REWORDED_REPEAT]
                ),
            )
        ).all()
        for similarity in similarity_rows:
            repeat_counts[similarity.source_question_id] = (
                repeat_counts.get(similarity.source_question_id, 0) + 1
            )
            repeat_counts[similarity.target_question_id] = (
                repeat_counts.get(similarity.target_question_id, 0) + 1
            )

    # Load QuestionTopicMap mappings ordered highest-confidence first (exclude rejected mappings)
    qtm_records = (
        list(
            db.scalars(
                select(QuestionTopicMap)
                .where(
                    QuestionTopicMap.question_id.in_(question_ids),
                    QuestionTopicMap.verification_status != VerificationStatus.REJECTED,
                )
                .order_by(QuestionTopicMap.confidence.desc().nullslast())
            ).all()
        )
        if question_ids
        else []
    )
    question_to_topic_ids: Dict[UUID, List[UUID]] = {}
    verified_topic_ids: set[UUID] = set()
    for qtm in qtm_records:
        question_to_topic_ids.setdefault(qtm.question_id, []).append(qtm.topic_id)
        if qtm.verification_status == VerificationStatus.VERIFIED:
            verified_topic_ids.add(qtm.topic_id)

    topic_aggregates: Dict[UUID, Dict[str, Any]] = {}
    subtopic_aggregates: Dict[UUID, Dict[UUID, Dict[str, Any]]] = {}
    for topic in official_topics:
        u = topic_to_unit[topic.id]
        u_topics = topics_by_unit.get(u.id, [])
        t_subtopics = subtopics_by_topic.get(topic.id, [])
        is_wrapper = (
            len(u_topics) == 1
            and _normalize_heading(topic.title) == _normalize_heading(u.title)
            and len(t_subtopics) > 0
        )
        topic_aggregates[topic.id] = {
            "topic_id": str(topic.id),
            "topic_key": slugify_topic_key(topic.title),
            "topic_title": topic.title,
            "topic_kind": getattr(topic, "kind", "SYLLABUS") or "SYLLABUS",
            "order_index": topic.order_index,
            "is_unit_wrapper": is_wrapper,
            "unit_id": str(u.id),
            "unit_number": u.order_index,
            "unit_title": u.title,
            "frequency": 0,
            "top_level_question_count": 0,
            "subquestion_count": 0,
            "unattributed_subtopic_questions": 0,
            "questions_with_marks": 0,
            "total_marks": 0,
            "years": set(),
            "cie_count": 0,
            "see_count": 0,
            "cie_paper_ids": set(),
            "see_paper_ids": set(),
            "repeat_count": 0,
            "paper_ids": set(),
            "paper_refs": [],
            "question_ids": set(),
            "sample_questions": [],
            "question_types": Counter(),
            "difficulties": Counter(),
            "bloom_levels": Counter(),
            "marks_distribution": Counter(),
            "related_concepts": set(),
            "provisional": False,
        }
        subtopic_aggregates[topic.id] = {
            st.id: {
                "subtopic_id": str(st.id),
                "topic_id": str(topic.id),
                "topic_key": slugify_topic_key(f"{topic.title}-{st.title}"),
                "title": st.title,
                "order_index": st.order_index,
                "unit_number": u.order_index,
                "unit_title": u.title,
                "frequency": 0,
                "top_level_question_count": 0,
                "subquestion_count": 0,
                "questions_with_marks": 0,
                "total_marks": 0,
                "years": set(),
                "cie_count": 0,
                "see_count": 0,
                "cie_paper_ids": set(),
                "see_paper_ids": set(),
                "paper_ids": set(),
                "repeat_count": 0,
            }
            for st in t_subtopics
        }

    provisional_aggregates: Dict[str, Dict[str, Any]] = {}
    unit_question_counts: Counter = Counter()
    unit_top_level_counts: Counter = Counter()
    unit_subquestion_counts: Counter = Counter()
    unit_cie_question_counts: Counter = Counter()
    unit_see_question_counts: Counter = Counter()
    unit_cie_paper_ids: Dict[int, set] = {}
    unit_see_paper_ids: Dict[int, set] = {}
    unit_questions_with_marks: Counter = Counter()
    unit_marks: Counter = Counter()
    known_marks_total = 0
    total_top_level_questions = 0
    total_subquestions = 0

    for question, document, paper in question_rows:
        classification = classifications.get(question.id)
        marks = question.marks
        if marks is not None:
            known_marks_total += marks
        granularity = _classify_question_granularity(question.question_number)
        if granularity == "subquestion":
            total_subquestions += 1
        else:
            total_top_level_questions += 1

        mapped_tids = question_to_topic_ids.get(question.id, [])
        if mapped_tids:
            primary_unit_counted = False
            for tid in mapped_tids:
                agg = topic_aggregates.get(tid)
                if not agg:
                    continue
                agg["question_ids"].add(question.id)
                agg["frequency"] += 1
                if granularity == "subquestion":
                    agg["subquestion_count"] += 1
                else:
                    agg["top_level_question_count"] += 1
                if marks is not None:
                    agg["questions_with_marks"] += 1
                    agg["total_marks"] += marks
                    agg["marks_distribution"][str(marks)] += 1
                if paper.examination_year:
                    agg["years"].add(paper.examination_year)
                if paper.exam_type == ExamType.CIE:
                    agg["cie_count"] += 1
                    agg["cie_paper_ids"].add(paper.id)
                elif paper.exam_type == ExamType.SEE:
                    agg["see_count"] += 1
                    agg["see_paper_ids"].add(paper.id)
                agg["repeat_count"] += repeat_counts.get(question.id, 0)
                agg["paper_ids"].add(paper.id)
                if paper.id not in {ref["paper_id"] for ref in agg["paper_refs"]}:
                    agg["paper_refs"].append(_paper_ref(paper, document))
                if classification:
                    if classification.question_type:
                        agg["question_types"][classification.question_type] += 1
                    if classification.difficulty:
                        agg["difficulties"][classification.difficulty] += 1
                    if classification.bloom_taxonomy:
                        agg["bloom_levels"][classification.bloom_taxonomy] += 1
                    for concept in classification.related_concepts or []:
                        agg["related_concepts"].add(str(concept))
                if len(agg["sample_questions"]) < 8:
                    agg["sample_questions"].append(
                        {
                            "question_id": str(question.id),
                            "question_number": question.question_number,
                            "text": question.extracted_text,
                            "marks": marks,
                            "year": paper.examination_year,
                            "exam_type": paper.exam_type.value if paper.exam_type else None,
                            "paper_id": str(paper.id),
                            "paper_title": paper.title or document.original_filename,
                            "page_number": question.original_page_number,
                        }
                    )

                # Subtopic attribution inside this topic
                t_subs = subtopics_by_topic.get(tid, [])
                matched_subs = _match_question_to_subtopics(question.extracted_text, classification, t_subs)
                if matched_subs:
                    for st in matched_subs:
                        st_agg = subtopic_aggregates[tid].get(st.id)
                        if not st_agg:
                            continue
                        st_agg["frequency"] += 1
                        if granularity == "subquestion":
                            st_agg["subquestion_count"] += 1
                        else:
                            st_agg["top_level_question_count"] += 1
                        if marks is not None:
                            st_agg["questions_with_marks"] += 1
                            st_agg["total_marks"] += marks
                        if paper.examination_year:
                            st_agg["years"].add(paper.examination_year)
                        if paper.exam_type == ExamType.CIE:
                            st_agg["cie_count"] += 1
                            st_agg["cie_paper_ids"].add(paper.id)
                        elif paper.exam_type == ExamType.SEE:
                            st_agg["see_count"] += 1
                            st_agg["see_paper_ids"].add(paper.id)
                        st_agg["paper_ids"].add(paper.id)
                        st_agg["repeat_count"] += repeat_counts.get(question.id, 0)
                elif t_subs:
                    agg["unattributed_subtopic_questions"] += 1

                # Count each mapped question only once in unit-level statistics (primary mapped unit)
                if not primary_unit_counted:
                    primary_unit_counted = True
                    u_num = agg["unit_number"]
                    unit_question_counts[u_num] += 1
                    if granularity == "subquestion":
                        unit_subquestion_counts[u_num] += 1
                    else:
                        unit_top_level_counts[u_num] += 1
                    if paper.exam_type == ExamType.CIE:
                        unit_cie_question_counts[u_num] += 1
                        unit_cie_paper_ids.setdefault(u_num, set()).add(paper.id)
                    elif paper.exam_type == ExamType.SEE:
                        unit_see_question_counts[u_num] += 1
                        unit_see_paper_ids.setdefault(u_num, set()).add(paper.id)
                    if marks is not None:
                        unit_questions_with_marks[u_num] += 1
                        unit_marks[u_num] += marks
        else:
            # Unmapped question
            topic_title = (
                (classification.main_topic if classification else None)
                or "Unclassified / Provisional"
            )
            p_agg = provisional_aggregates.setdefault(
                topic_title,
                {
                    "topic_id": None,
                    "topic_key": slugify_topic_key(topic_title),
                    "topic_title": topic_title,
                    "topic_kind": "SYLLABUS",
                    "order_index": 0,
                    "is_unit_wrapper": False,
                    "unit_id": None,
                    "unit_number": classification.unit_number if classification else None,
                    "unit_title": classification.suggested_unit_title if classification else None,
                    "frequency": 0,
                    "top_level_question_count": 0,
                    "subquestion_count": 0,
                    "unattributed_subtopic_questions": 0,
                    "questions_with_marks": 0,
                    "total_marks": 0,
                    "years": set(),
                    "cie_count": 0,
                    "see_count": 0,
                    "cie_paper_ids": set(),
                    "see_paper_ids": set(),
                    "repeat_count": 0,
                    "paper_ids": set(),
                    "paper_refs": [],
                    "question_ids": set(),
                    "sample_questions": [],
                    "question_types": Counter(),
                    "difficulties": Counter(),
                    "bloom_levels": Counter(),
                    "marks_distribution": Counter(),
                    "related_concepts": set(),
                    "provisional": True,
                },
            )
            p_agg["question_ids"].add(question.id)
            p_agg["frequency"] += 1
            if granularity == "subquestion":
                p_agg["subquestion_count"] += 1
            else:
                p_agg["top_level_question_count"] += 1
            if marks is not None:
                p_agg["questions_with_marks"] += 1
                p_agg["total_marks"] += marks
                p_agg["marks_distribution"][str(marks)] += 1
            if paper.examination_year:
                p_agg["years"].add(paper.examination_year)
            if paper.exam_type == ExamType.CIE:
                p_agg["cie_count"] += 1
                p_agg["cie_paper_ids"].add(paper.id)
            elif paper.exam_type == ExamType.SEE:
                p_agg["see_count"] += 1
                p_agg["see_paper_ids"].add(paper.id)
            p_agg["repeat_count"] += repeat_counts.get(question.id, 0)
            p_agg["paper_ids"].add(paper.id)
            if paper.id not in {ref["paper_id"] for ref in p_agg["paper_refs"]}:
                p_agg["paper_refs"].append(_paper_ref(paper, document))
            if classification:
                if classification.question_type:
                    p_agg["question_types"][classification.question_type] += 1
                if classification.difficulty:
                    p_agg["difficulties"][classification.difficulty] += 1
                if classification.bloom_taxonomy:
                    p_agg["bloom_levels"][classification.bloom_taxonomy] += 1
                for concept in classification.related_concepts or []:
                    p_agg["related_concepts"].add(str(concept))
            if len(p_agg["sample_questions"]) < 8:
                p_agg["sample_questions"].append(
                    {
                        "question_id": str(question.id),
                        "question_number": question.question_number,
                        "text": question.extracted_text,
                        "marks": marks,
                        "year": paper.examination_year,
                        "exam_type": paper.exam_type.value if paper.exam_type else None,
                        "paper_id": str(paper.id),
                        "paper_title": paper.title or document.original_filename,
                        "page_number": question.original_page_number,
                    }
                )
            if not official_topics and classification and classification.unit_number:
                u_num = classification.unit_number
                unit_question_counts[u_num] += 1
                if granularity == "subquestion":
                    unit_subquestion_counts[u_num] += 1
                else:
                    unit_top_level_counts[u_num] += 1
                if paper.exam_type == ExamType.CIE:
                    unit_cie_question_counts[u_num] += 1
                    unit_cie_paper_ids.setdefault(u_num, set()).add(paper.id)
                elif paper.exam_type == ExamType.SEE:
                    unit_see_question_counts[u_num] += 1
                    unit_see_paper_ids.setdefault(u_num, set()).add(paper.id)
                if marks is not None:
                    unit_questions_with_marks[u_num] += 1
                    unit_marks[u_num] += marks

    # Only official syllabus topics are displayed at the official hierarchy level when available.
    # Fallback to provisional aggregates only if no official syllabus topics exist.
    all_aggs = list(topic_aggregates.values()) if official_topics else list(provisional_aggregates.values())
    max_marks = max((item["total_marks"] for item in all_aggs), default=1)
    all_sub_aggs = [
        st_agg
        for t_map in subtopic_aggregates.values()
        for st_agg in t_map.values()
    ]
    max_subtopic_marks = max((item["total_marks"] for item in all_sub_aggs), default=1)
    total_subtopics_count = len(all_sub_aggs)
    appeared_subtopics_count = 0

    topic_insights: List[Dict[str, Any]] = []
    for data in all_aggs:
        years = sorted(data["years"], reverse=True)
        appeared_recently = bool(years and years[0] >= (current_year - 2))
        papers_appeared = len(data["paper_ids"])
        cie_papers_appeared = len(data["cie_paper_ids"])
        see_papers_appeared = len(data["see_paper_ids"])

        if total_papers < 2 or (papers_appeared == 0 and not data["provisional"]):
            if papers_appeared == 0:
                score = 0.0
                category = "INSUFFICIENT_DATA"
                breakdown = {
                    "frequency_score": 0.0,
                    "marks_score": 0.0,
                    "recency_score": 0.0,
                    "repeat_bonus": 0.0,
                }
            else:
                score, category, breakdown = calculate_topic_priority_score(
                    frequency=papers_appeared,
                    total_marks=data["total_marks"],
                    max_frequency=max(total_papers, 1),
                    max_marks=max_marks,
                    appeared_recently=appeared_recently,
                    repeat_count=data["repeat_count"],
                    total_papers=total_papers,
                )
        else:
            score, category, breakdown = calculate_topic_priority_score(
                frequency=papers_appeared,
                total_marks=data["total_marks"],
                max_frequency=max(total_papers, 1),
                max_marks=max_marks,
                appeared_recently=appeared_recently,
                repeat_count=data["repeat_count"],
                total_papers=total_papers,
            )

        generic_topic = is_generic_topic(data["topic_title"])
        if generic_topic:
            score = 0.0
            category = "INSUFFICIENT_DATA"

        if papers_appeared > 0:
            pct = round((papers_appeared / max(total_papers, 1)) * 100)
            why_important = (
                f"Appeared in {papers_appeared} of {total_papers} analysed paper(s) ({pct}%), "
                f"{data['frequency']} question appearance(s)"
            )
            if generic_topic:
                why_important = (
                    f"{data['frequency']} question(s) had no strong subject keyword match. "
                    "They are grouped in this unclassified provisional bucket and are not used as a priority signal."
                )
            if data["questions_with_marks"]:
                why_important += f", {data['total_marks']} total marks"
            if data["repeat_count"]:
                why_important += f", {data['repeat_count']} repeat link(s)"
            if years:
                why_important += f". Most recent: {years[0]}."
            why_important += " This is a historical priority signal, not a prediction."
        else:
            unit_str = f"Unit {data['unit_number']}" if data["unit_number"] is not None else "the"
            why_important = (
                f"Not yet appeared in the {total_papers} analysed paper(s). "
                f"Included as part of the official {unit_str} syllabus."
            )

        # Build structured subtopics list with historical counts & backend-computed priority score
        subtopic_items: List[Dict[str, Any]] = []
        if data["topic_id"]:
            try:
                tid_uuid = UUID(data["topic_id"])
            except Exception:
                tid_uuid = None
            if tid_uuid and tid_uuid in subtopic_aggregates:
                ordered_subs = sorted(
                    subtopic_aggregates[tid_uuid].values(),
                    key=lambda s: s["order_index"],
                )
                for st in ordered_subs:
                    st_papers = len(st["paper_ids"])
                    st_cie_papers = len(st["cie_paper_ids"])
                    st_see_papers = len(st["see_paper_ids"])
                    st_years = sorted(st["years"], reverse=True)
                    if st["frequency"] > 0:
                        appeared_subtopics_count += 1
                    if st_papers == 0:
                        st_score = 0.0
                        st_cat = "INSUFFICIENT_DATA"
                        st_breakdown = {
                            "frequency_score": 0.0,
                            "marks_score": 0.0,
                            "recency_score": 0.0,
                            "repeat_bonus": 0.0,
                        }
                        st_why = (
                            f"Not yet matched in the {total_papers} analysed paper(s). "
                            "Included as part of the official syllabus."
                        )
                    else:
                        st_recent = bool(st_years and st_years[0] >= (current_year - 2))
                        st_score, st_cat, st_breakdown = calculate_topic_priority_score(
                            frequency=st_papers,
                            total_marks=st["total_marks"],
                            max_frequency=max(total_papers, 1),
                            max_marks=max(max_subtopic_marks, 1),
                            appeared_recently=st_recent,
                            repeat_count=st["repeat_count"],
                            total_papers=total_papers,
                        )
                        st_pct = round((st_papers / max(total_papers, 1)) * 100)
                        st_why = (
                            f"Matched {st['frequency']} question appearance(s) across "
                            f"{st_papers} of {total_papers} analysed paper(s) ({st_pct}%)"
                        )
                        if st["questions_with_marks"]:
                            st_why += f", {st['total_marks']} total marks"
                        if st["repeat_count"]:
                            st_why += f", {st['repeat_count']} repeat link(s)"
                        if st_years:
                            st_why += f". Most recent: {st_years[0]}."
                        st_why += " Historical analysis only, not a future exam prediction."

                    subtopic_items.append(
                        {
                            "subtopic_id": st["subtopic_id"],
                            "topic_id": st["topic_id"],
                            "topic_key": st["topic_key"],
                            "title": st["title"],
                            "order_index": st["order_index"],
                            "unit_number": st["unit_number"],
                            "unit_title": st["unit_title"],
                            "frequency": st["frequency"],
                            "question_count": st["frequency"],
                            "top_level_question_count": st["top_level_question_count"],
                            "subquestion_count": st["subquestion_count"],
                            "distinct_papers_count": st_papers,
                            "papers_appeared": st_papers,
                            "cie_frequency": st["cie_count"],
                            "see_frequency": st["see_count"],
                            "cie_papers_appeared": st_cie_papers,
                            "see_papers_appeared": st_see_papers,
                            "questions_with_marks": st["questions_with_marks"],
                            "total_marks": st["total_marks"],
                            "avg_marks": round(st["total_marks"] / max(st["questions_with_marks"], 1), 1)
                            if st["questions_with_marks"]
                            else 0.0,
                            "last_appeared_year": st_years[0] if st_years else None,
                            "years_appeared": st_years,
                            "repeat_count": st["repeat_count"],
                            "priority_score": st_score,
                            "priority_category": st_cat,
                            "priority_label": PRIORITY_LABELS.get(st_cat, st_cat),
                            "score_breakdown": st_breakdown,
                            "why_important": st_why,
                        }
                    )

        topic_insights.append(
            {
                "topic_id": data["topic_id"],
                "topic_key": data["topic_key"],
                "topic_title": data["topic_title"],
                "topic_kind": data["topic_kind"],
                "order_index": data["order_index"],
                "is_unit_wrapper": data["is_unit_wrapper"],
                "unit_id": data["unit_id"],
                "unit_number": data["unit_number"],
                "unit_title": data["unit_title"],
                "frequency": data["frequency"],
                "question_count": data["frequency"],
                "top_level_question_count": data["top_level_question_count"],
                "subquestion_count": data["subquestion_count"],
                "unattributed_subtopic_questions": data["unattributed_subtopic_questions"],
                "distinct_papers_count": papers_appeared,
                "papers_appeared": papers_appeared,
                "cie_papers_appeared": cie_papers_appeared,
                "see_papers_appeared": see_papers_appeared,
                "questions_with_marks": data["questions_with_marks"],
                "total_marks": data["total_marks"],
                "avg_marks": round(data["total_marks"] / max(data["questions_with_marks"], 1), 1)
                if data["questions_with_marks"]
                else 0.0,
                "last_appeared_year": years[0] if years else None,
                "years_appeared": years,
                "cie_frequency": data["cie_count"],
                "see_frequency": data["see_count"],
                "repeat_count": data["repeat_count"],
                "priority_score": score,
                "priority_category": category,
                "priority_label": "UNCLASSIFIED" if generic_topic else PRIORITY_LABELS.get(category, category),
                "score_breakdown": breakdown,
                "why_important": why_important,
                "provisional": data["provisional"],
                "subtopics": subtopic_items,
                "question_type_distribution": dict(data["question_types"]),
                "difficulty_distribution": dict(data["difficulties"]),
                "bloom_distribution": dict(data["bloom_levels"]),
                "marks_distribution": dict(data["marks_distribution"]),
                "related_concepts": sorted(data["related_concepts"])[:8],
                "papers": data["paper_refs"],
                "sample_questions": data["sample_questions"],
            }
        )

    topic_insights.sort(
        key=lambda item: (item["priority_score"], item["frequency"], -(item["unit_number"] or 99)),
        reverse=True,
    )

    # Unit stats are only produced when an official syllabus exists.
    unit_stats: List[Dict[str, Any]] = []
    if units:
        total_known_marks = sum(unit_marks.values())
        unit_rubric_marks = exam_scheme.get("unit_marks", {}) if exam_scheme else {}
        for unit in units:
            question_count = unit_question_counts.get(unit.order_index, 0)
            marks = unit_marks.get(unit.order_index, 0)
            q_with_marks = unit_questions_with_marks.get(unit.order_index, 0)
            u_topics = topics_by_unit.get(unit.id, [])
            u_appeared_topics = sum(
                1
                for t in u_topics
                if topic_aggregates.get(t.id, {}).get("frequency", 0) > 0
            )
            u_subtopics_total = sum(len(subtopics_by_topic.get(t.id, [])) for t in u_topics)
            official_see = unit_rubric_marks.get(str(unit.order_index))
            unit_stats.append(
                {
                    "unit_id": str(unit.id),
                    "unit_number": unit.order_index,
                    "title": unit.title,
                    "duration_hours": unit.duration_hours,
                    "question_count": question_count,
                    "top_level_question_count": unit_top_level_counts.get(unit.order_index, 0),
                    "subquestion_count": unit_subquestion_counts.get(unit.order_index, 0),
                    "cie_question_count": unit_cie_question_counts.get(unit.order_index, 0),
                    "see_question_count": unit_see_question_counts.get(unit.order_index, 0),
                    "cie_papers_appeared": len(unit_cie_paper_ids.get(unit.order_index, set())),
                    "see_papers_appeared": len(unit_see_paper_ids.get(unit.order_index, set())),
                    "questions_with_marks": q_with_marks,
                    "total_marks": marks,
                    "marks_available": q_with_marks > 0,
                    "marks_percentage": round((marks / total_known_marks) * 100, 1) if total_known_marks > 0 else 0.0,
                    "official_see_marks": official_see,
                    "official_topic_count": len(u_topics),
                    "appeared_topic_count": u_appeared_topics,
                    "official_subtopic_count": u_subtopics_total,
                }
            )

    # Repeated-question clusters with paper references.
    clusters: List[Dict[str, Any]] = []
    if question_ids:
        rows = db.execute(
            select(QuestionSimilarity, Question)
            .join(Question, QuestionSimilarity.target_question_id == Question.id)
            .where(
                QuestionSimilarity.source_question_id.in_(question_ids),
                QuestionSimilarity.similarity_score >= 0.45,
            )
            .order_by(QuestionSimilarity.similarity_score.desc())
        ).all()
        seen_pairs = set()
        for similarity, target_question in rows:
            pair_key = tuple(
                sorted([str(similarity.source_question_id), str(similarity.target_question_id)])
            )
            if pair_key in seen_pairs:
                continue
            seen_pairs.add(pair_key)
            source_question = db.get(Question, similarity.source_question_id)
            if not source_question:
                continue
            source_paper_doc = paper_by_doc.get(source_question.document_id)
            target_paper_doc = paper_by_doc.get(target_question.document_id)
            if not source_paper_doc or not target_paper_doc:
                continue
            source_paper, source_doc = source_paper_doc
            target_paper, target_doc = target_paper_doc
            source_classification = classifications.get(source_question.id)
            target_classification = classifications.get(target_question.id)
            clusters.append(
                {
                    "source_id": str(source_question.id),
                    "source_text": source_question.extracted_text,
                    "source_marks": source_question.marks,
                    "source_question_number": source_question.question_number,
                    "source_topic": source_classification.main_topic if source_classification else None,
                    "source_paper": _paper_ref(source_paper, source_doc),
                    "target_id": str(target_question.id),
                    "target_text": target_question.extracted_text,
                    "target_marks": target_question.marks,
                    "target_question_number": target_question.question_number,
                    "target_topic": target_classification.main_topic if target_classification else None,
                    "target_paper": _paper_ref(target_paper, target_doc),
                    "similarity_score": similarity.similarity_score,
                    "repeat_category": similarity.repeat_category.value,
                    "explanation": similarity.explanation,
                }
            )

    # Syllabus coverage: only official topics with verified historical question mappings count as covered.
    syllabus_status = "AVAILABLE" if units else "PENDING"
    coverage_gaps: List[Dict[str, Any]] = []
    coverage_score = 0.0
    total_official_topics = len(official_topics)
    appeared_topic_count = 0
    verified_covered_topics = 0
    if units:
        appeared_topic_ids = {
            item["topic_id"]
            for item in topic_insights
            if item.get("topic_id") and item.get("frequency", 0) > 0 and not item.get("provisional")
        }
        appeared_topic_count = len(appeared_topic_ids)
        verified_topic_str_ids = {str(tid) for tid in verified_topic_ids}
        all_syllabus_topics = 0
        for unit in units:
            for topic in topics_by_unit.get(unit.id, []):
                all_syllabus_topics += 1
                is_verified = str(topic.id) in verified_topic_str_ids
                if is_verified:
                    verified_covered_topics += 1
                else:
                    coverage_gaps.append(
                        {
                            "unit_number": unit.order_index,
                            "unit_title": unit.title,
                            "topic_title": topic.title,
                            "appeared_in_papers": str(topic.id) in appeared_topic_ids,
                        }
                    )
        if all_syllabus_topics:
            coverage_score = round((verified_covered_topics / all_syllabus_topics) * 100, 1)

    study_first = [
        {
            "topic_id": item.get("topic_id"),
            "topic_title": item["topic_title"],
            "unit_number": item["unit_number"],
            "unit_title": item.get("unit_title"),
            "priority_score": item["priority_score"],
            "priority_label": item["priority_label"],
            "distinct_papers_count": item.get("distinct_papers_count", 0),
            "total_marks": item.get("total_marks", 0),
        }
        for item in topic_insights
        if item["priority_score"] > 0
    ][:5]
    frequent_repeats = [
        {
            "text": cluster["source_text"],
            "marks": cluster["source_marks"],
            "similarity": cluster["similarity_score"],
            "repeat_category": cluster["repeat_category"],
        }
        for cluster in clusters[:5]
    ]
    revision_order = [
        {
            "topic_id": item.get("topic_id"),
            "topic_title": item["topic_title"],
            "unit_number": item["unit_number"],
            "unit_title": item.get("unit_title"),
            "rank": index + 1,
            "priority_score": item["priority_score"],
            "priority_label": item["priority_label"],
        }
        for index, item in enumerate(topic_insights)
    ]

    data_notes: List[str] = []
    if total_papers == 0:
        data_notes.append("No active question papers are available for this subject.")
    elif total_see_papers == 1:
        data_notes.append(
            "Historical SEE evidence is based on only 1 uploaded SEE paper. Question appearances represent questions found in that paper and do not establish repetition across multiple SEE examinations."
        )
    elif total_see_papers == 0:
        data_notes.append(
            "No SEE examination paper is uploaded yet for this subject; historical counts currently reflect uploaded CIE papers only."
        )
    if syllabus_status == "PENDING":
        data_notes.append(
            "No official syllabus is uploaded. Topics are AI-discovered/provisional and syllabus coverage is pending."
        )
    if known_marks_total == 0 and total_questions:
        data_notes.append(
            "Marks could not be read from these PDFs; marks-based statistics only include values that were extracted."
        )

    recommendations = {
        "study_first": study_first,
        "frequent_repeats": frequent_repeats,
        "revision_order": revision_order,
        "coverage_gaps": coverage_gaps[:20],
        "total_official_topics": total_official_topics,
        "appeared_topic_count": appeared_topic_count,
        "verified_covered_topics": verified_covered_topics,
        "total_cie_papers": total_cie_papers,
        "total_see_papers": total_see_papers,
        "top_level_question_count": total_top_level_questions,
        "subquestion_count": total_subquestions,
        "total_subtopics": total_subtopics_count,
        "appeared_subtopic_count": appeared_subtopics_count,
        "exam_scheme": exam_scheme,
        "insufficient_data": total_papers < 2,
        "syllabus_status": syllabus_status,
        "ai_provider": get_ai_provider_status(),
        "data_notes": data_notes,
    }

    summary = db.scalar(
        select(SubjectAnalysisSummary).where(SubjectAnalysisSummary.subject_id == subject_id)
    )
    if not summary:
        summary = SubjectAnalysisSummary(
            subject_id=subject_id,
            total_papers=total_papers,
            total_questions=total_questions,
            coverage_score=coverage_score,
            unit_stats=unit_stats,
            topic_insights=topic_insights,
            repeated_question_clusters=clusters,
            recommendations=recommendations,
        )
        db.add(summary)
    else:
        summary.total_papers = total_papers
        summary.total_questions = total_questions
        summary.coverage_score = coverage_score
        summary.unit_stats = unit_stats
        summary.topic_insights = topic_insights
        summary.repeated_question_clusters = clusters
        summary.recommendations = recommendations
        summary.calculated_at = datetime.now(timezone.utc)

    db.commit()
    db.refresh(summary)
    return summary
