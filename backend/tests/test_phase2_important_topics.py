"""Comprehensive tests for Phase 2: Complete Syllabus-Based PYQ Analysis and Important Topics System."""

import uuid
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.api import analysis_routes
from app.api.deps import get_current_user, require_admin
from app.database.connection import get_db
from app.main import app
from app.models.academic import StudentProfile, StudentSubjectEnrollment, Subject
from app.models.analysis import (
    AnalysisJob,
    AnalysisJobStatus,
    QuestionClassification,
    SubjectAnalysisSummary,
)
from app.models.document import ExamType, QuestionPaper, UploadedDocument
from app.models.progress import Bookmark
from app.models.question import Question, QuestionTopicMap
from app.models.syllabus import Subtopic, Topic, Unit, VerificationStatus
from app.models.user import AccountStatus, UserRole
from app.services.ai_provider import RuleAndKeywordAIProvider
from app.services.pyq_statistics import (
    _classify_question_granularity,
    calculate_topic_priority_score,
    compute_subject_analysis,
)


def _admin_user():
    return SimpleNamespace(
        id=uuid.uuid4(),
        full_name="Faculty Admin",
        email="admin@rvce.edu.in",
        role=UserRole.ADMIN_FACULTY,
        account_status=AccountStatus.ACTIVE,
        email_verified=True,
    )


def _student_user():
    return SimpleNamespace(
        id=uuid.uuid4(),
        full_name="Engineering Student",
        email="student@rvce.edu.in",
        role=UserRole.STUDENT,
        account_status=AccountStatus.ACTIVE,
        email_verified=True,
    )


# ---------------------------------------------------------------------------
# 1. Deterministic Topic Priority Scoring Tests
# ---------------------------------------------------------------------------
def test_priority_score_formula_weights():
    # Perfect score test: 100% freq (40) + 100% marks (30) + recent (20) + 2 repeats (10) = 100
    score, cat, breakdown = calculate_topic_priority_score(
        frequency=5,
        total_marks=50,
        max_frequency=5,
        max_marks=50,
        appeared_recently=True,
        repeat_count=2,
        total_papers=4,
    )
    assert score == 100.0
    assert cat == "VERY_HIGH"
    assert breakdown["frequency_score"] == 40.0
    assert breakdown["marks_score"] == 30.0
    assert breakdown["recency_score"] == 20.0
    assert breakdown["repeat_bonus"] == 10.0


def test_priority_score_categories():
    # VERY_HIGH (>= 75.0)
    score1, cat1, _ = calculate_topic_priority_score(4, 40, 5, 50, True, 2, 4)
    assert score1 >= 75.0
    assert cat1 == "VERY_HIGH"

    # HIGH (55.0 to 74.9)
    score2, cat2, _ = calculate_topic_priority_score(3, 25, 5, 50, True, 0, 4)
    assert 55.0 <= score2 < 75.0
    assert cat2 == "HIGH"

    # MEDIUM (35.0 to 54.9)
    score3, cat3, _ = calculate_topic_priority_score(2, 25, 5, 50, True, 0, 4)
    assert 35.0 <= score3 < 55.0
    assert cat3 == "MEDIUM"

    # LOW (< 35.0)
    score4, cat4, _ = calculate_topic_priority_score(1, 5, 10, 100, False, 0, 4)
    assert score4 < 35.0
    assert cat4 == "LOW"

    # Insufficient data if total papers < 2
    score5, cat5, _ = calculate_topic_priority_score(5, 50, 5, 50, True, 2, 1)
    assert cat5 == "INSUFFICIENT_DATA"


# ---------------------------------------------------------------------------
# 2. Hybrid AI Provider & Mapping Tests
# ---------------------------------------------------------------------------
def test_ai_provider_hybrid_classification():
    provider = RuleAndKeywordAIProvider()
    syllabus = [
        {
            "id": uuid.uuid4(),
            "order_index": 1,
            "title": "Boolean Algebra and Combinational Logic",
            "topics": [
                {
                    "id": uuid.uuid4(),
                    "title": "Karnaugh Maps and Logic Minimization",
                    "subtopics": ["2-variable K-maps", "3-variable K-maps", "Don't care conditions", "Quine-McCluskey method"],
                },
                {
                    "id": uuid.uuid4(),
                    "title": "Arithmetic Circuits",
                    "subtopics": ["Half Adder", "Full Adder", "Ripple Carry Adder", "Carry Lookahead Adder"],
                },
            ],
        }
    ]

    res = provider.classify_question(
        question_text="Simplify the Boolean expression using a 4-variable Karnaugh Map with don't care conditions.",
        marks=8,
        syllabus_units=syllabus,
        subject_code="CS234AI",
        subject_name="Applied Digital Logic Design",
    )
    assert res.topic_id == syllabus[0]["topics"][0]["id"]
    assert res.suggested_topic_title == "Karnaugh Maps and Logic Minimization"
    assert res.unit_number == 1
    assert res.confidence >= 0.80
    assert res.provisional is False


# ---------------------------------------------------------------------------
# 3. Excluded Subjects Tests (CS238DL & MAT149AT)
# ---------------------------------------------------------------------------
def test_excluded_subjects_handling(monkeypatch):
    client = TestClient(app)
    student = _student_user()
    app.dependency_overrides[get_current_user] = lambda: student

    # Test CS238DL
    sub_id = uuid.uuid4()
    sub = Subject(id=sub_id, code="CS238DL", name="Applied Design Thinking Lab", active=True)
    profile = StudentProfile(id=uuid.uuid4(), user_id=student.id, student_name=student.full_name)
    summary = SubjectAnalysisSummary(
        id=uuid.uuid4(),
        subject_id=sub_id,
        total_papers=0,
        total_questions=0,
        coverage_score=0.0,
        unit_stats=[],
        topic_insights=[],
        repeated_question_clusters=[],
        recommendations={
            "insufficient_data": True,
            "syllabus_status": "EXCLUDED",
            "data_notes": ["Subject CS238DL is excluded from theory PYQ analysis."],
        },
    )

    monkeypatch.setattr(analysis_routes, "require_subject_access", lambda db, u, s_id: (profile, sub))

    class MockDB:
        def scalar(self, stmt):
            return summary

        def execute(self, stmt):
            class Res:
                def all(self):
                    return []
            return Res()

        def scalars(self, stmt):
            class Res:
                def all(self):
                    return []
            return Res()

    app.dependency_overrides[get_db] = lambda: MockDB()

    try:
        response = client.get(f"/api/v1/student/analysis/{sub_id}")
        assert response.status_code == 200
        data = response.json()
        assert data["subject_code"] == "CS238DL"
        assert data["syllabus_status"] == "EXCLUDED"
        assert data["total_papers"] == 0
        assert data["total_questions"] == 0
    finally:
        app.dependency_overrides.pop(get_current_user, None)
        app.dependency_overrides.pop(get_db, None)


# ---------------------------------------------------------------------------
# 4. Student Topic Bookmark Endpoints
# ---------------------------------------------------------------------------
def test_topic_bookmark_endpoints(monkeypatch):
    client = TestClient(app)
    student = _student_user()
    app.dependency_overrides[get_current_user] = lambda: student

    topic_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    sub_id = uuid.uuid4()
    profile_id = uuid.uuid4()

    topic = Topic(id=topic_id, unit_id=unit_id, title="Pipelining and Hazards", order_index=1)
    unit = Unit(id=unit_id, subject_id=sub_id, title="Processor Design", order_index=3)
    subject = Subject(id=sub_id, code="CS234AI", name="ADLD", active=True)
    profile = StudentProfile(id=profile_id, user_id=student.id, student_name=student.full_name)

    bookmarks_db = []

    monkeypatch.setattr(analysis_routes, "get_student_profile", lambda db, u: profile)
    monkeypatch.setattr(analysis_routes, "require_subject_access", lambda db, u, s_id: (profile, subject))
    monkeypatch.setattr(analysis_routes, "enrolled_subject_ids", lambda db, p: {sub_id})

    class MockBookmarkDB:
        def get(self, model, ident):
            if model == Topic and ident == topic_id:
                return topic
            if model == Unit and ident == unit_id:
                return unit
            return None

        def scalar(self, stmt):
            str_stmt = str(stmt).lower()
            if "bookmarks" in str_stmt:
                for b in bookmarks_db:
                    if b.topic_id == topic_id and b.student_profile_id == profile_id:
                        return b
                return None
            return None

        def scalars(self, stmt):
            class Res:
                def all(self):
                    return [b.topic_id for b in bookmarks_db]
            return Res()

        def add(self, obj):
            bookmarks_db.append(obj)

        def delete(self, obj):
            if obj in bookmarks_db:
                bookmarks_db.remove(obj)

        def commit(self):
            pass

        def execute(self, stmt):
            class Res:
                def all(self):
                    return [(topic, unit, subject, b) for b in bookmarks_db]
            return Res()

    app.dependency_overrides[get_db] = lambda: MockBookmarkDB()

    try:
        # 1. Bookmark topic
        res = client.post(f"/api/v1/student/bookmarks/topics/{topic_id}")
        assert res.status_code == 201
        assert res.json()["bookmarked"] is True
        assert len(bookmarks_db) == 1

        # 2. List bookmarked topics
        list_res = client.get("/api/v1/student/bookmarks/topics")
        assert list_res.status_code == 200
        items = list_res.json()["items"]
        assert len(items) == 1
        assert items[0]["topic_id"] == str(topic_id)
        assert items[0]["topic_title"] == "Pipelining and Hazards"
        assert items[0]["subject_code"] == "CS234AI"

        # 3. Remove bookmark
        del_res = client.delete(f"/api/v1/student/bookmarks/topics/{topic_id}")
        assert del_res.status_code == 200
        assert del_res.json()["bookmarked"] is False
        assert len(bookmarks_db) == 0
    finally:
        app.dependency_overrides.pop(get_current_user, None)
        app.dependency_overrides.pop(get_db, None)


# ---------------------------------------------------------------------------
# 5. Admin Official Topics Endpoint
# ---------------------------------------------------------------------------
def test_admin_get_subject_official_topics(monkeypatch):
    client = TestClient(app)
    admin = _admin_user()
    app.dependency_overrides[require_admin] = lambda: admin

    sub_id = uuid.uuid4()
    t1_id = uuid.uuid4()
    u1_id = uuid.uuid4()

    mock_structure = [
        {
            "id": u1_id,
            "order_index": 1,
            "title": "Unit 1: Combinational Circuits",
            "topics": [
                {"id": t1_id, "title": "Adders & Subtractors", "order_index": 1, "subtopics": []}
            ],
        }
    ]

    monkeypatch.setattr(
        analysis_routes,
        "get_subject_syllabus_structure",
        lambda db, subject_id: mock_structure,
    )

    class MockAdminDB:
        pass

    app.dependency_overrides[get_db] = lambda: MockAdminDB()

    try:
        res = client.get(f"/api/v1/admin/analysis/subjects/{sub_id}/topics")
        assert res.status_code == 200
        data = res.json()
        assert data["total"] == 1
        assert data["items"][0]["topic_id"] == str(t1_id)
        assert data["items"][0]["topic_title"] == "Adders & Subtractors"
        assert data["items"][0]["unit_number"] == 1
    finally:
        app.dependency_overrides.pop(require_admin, None)
        app.dependency_overrides.pop(get_db, None)


# ---------------------------------------------------------------------------
# 6. Bookmark Subject-Enrollment Authorization & Role Guard
# ---------------------------------------------------------------------------
def test_topic_bookmark_enforces_enrollment_and_student_role(monkeypatch):
    from fastapi import HTTPException

    client = TestClient(app)
    student = _student_user()
    admin = _admin_user()

    topic_id = uuid.uuid4()
    unit_id = uuid.uuid4()
    un_enrolled_sub_id = uuid.uuid4()

    topic = Topic(id=topic_id, unit_id=unit_id, title="Quantum Gates", order_index=1)
    unit = Unit(id=unit_id, subject_id=un_enrolled_sub_id, title="Quantum Basics", order_index=1)

    class MockAuthDB:
        def get(self, model, ident):
            if model == Topic and ident == topic_id:
                return topic
            if model == Unit and ident == unit_id:
                return unit
            return None

    app.dependency_overrides[get_db] = lambda: MockAuthDB()

    def _deny_access(db, user, subject_id):
        raise HTTPException(status_code=403, detail="This content is not available for your enrollment")

    monkeypatch.setattr(analysis_routes, "require_subject_access", _deny_access)

    try:
        # Un-enrolled student cannot bookmark topic
        app.dependency_overrides[get_current_user] = lambda: student
        res_post = client.post(f"/api/v1/student/bookmarks/topics/{topic_id}")
        assert res_post.status_code == 403

        res_del = client.delete(f"/api/v1/student/bookmarks/topics/{topic_id}")
        assert res_del.status_code == 403

        # Admin cannot access student bookmark endpoints
        app.dependency_overrides[get_current_user] = lambda: admin
        res_admin = client.post(f"/api/v1/student/bookmarks/topics/{topic_id}")
        assert res_admin.status_code == 403
    finally:
        app.dependency_overrides.pop(get_current_user, None)
        app.dependency_overrides.pop(get_db, None)


# ---------------------------------------------------------------------------
# 7. Coverage, Unit Double-Counting Avoidance & Missing Marks Tests
# ---------------------------------------------------------------------------
def test_compute_subject_analysis_coverage_unit_aggregation_and_missing_marks():
    sub_id = uuid.uuid4()
    ver_id = uuid.uuid4()
    u1_id = uuid.uuid4()
    u2_id = uuid.uuid4()
    t1_id = uuid.uuid4()
    t2_id = uuid.uuid4()
    t3_id = uuid.uuid4()
    doc1_id = uuid.uuid4()
    doc2_id = uuid.uuid4()
    p1_id = uuid.uuid4()
    p2_id = uuid.uuid4()
    q1_id = uuid.uuid4()
    q2_id = uuid.uuid4()

    subject = Subject(id=sub_id, code="CS235AT", name="Operating Systems", active=True)
    version = SimpleNamespace(id=ver_id, subject_id=sub_id, active=True, created_at=None)
    u1 = Unit(id=u1_id, subject_id=sub_id, syllabus_version_id=ver_id, title="Process Mgmt", order_index=1)
    u2 = Unit(id=u2_id, subject_id=sub_id, syllabus_version_id=ver_id, title="Memory Mgmt", order_index=2)
    t1 = Topic(id=t1_id, unit_id=u1_id, title="Processes", order_index=1)
    t2 = Topic(id=t2_id, unit_id=u1_id, title="Threads", order_index=2)
    t3 = Topic(id=t3_id, unit_id=u2_id, title="Paging", order_index=1)

    doc1 = UploadedDocument(id=doc1_id, original_filename="p1.pdf", title="CIE 1", file_type="pdf", file_size=10, storage_path="p1", subject_id=sub_id, academic_scheme_id=uuid.uuid4(), semester_id=uuid.uuid4(), exam_type=ExamType.CIE, uploaded_by=uuid.uuid4(), active=True)
    doc2 = UploadedDocument(id=doc2_id, original_filename="p2.pdf", title="CIE 2", file_type="pdf", file_size=10, storage_path="p2", subject_id=sub_id, academic_scheme_id=uuid.uuid4(), semester_id=uuid.uuid4(), exam_type=ExamType.CIE, uploaded_by=uuid.uuid4(), active=True)
    p1 = QuestionPaper(id=p1_id, uploaded_document_id=doc1_id, title="CIE 1", subject_id=sub_id, academic_scheme_id=doc1.academic_scheme_id, semester_id=doc1.semester_id, exam_type=ExamType.CIE, examination_year=2025)
    p2 = QuestionPaper(id=p2_id, uploaded_document_id=doc2_id, title="CIE 2", subject_id=sub_id, academic_scheme_id=doc2.academic_scheme_id, semester_id=doc2.semester_id, exam_type=ExamType.CIE, examination_year=2025)

    # q1 maps to BOTH t1 (primary VERIFIED, 0.90) and t3 (secondary PENDING, 0.76) -> should count ONCE in Unit 1!
    # q2 has missing marks (None) and maps to t1 (VERIFIED, 0.85)
    q1 = Question(id=q1_id, document_id=doc1_id, question_number="1", sequence=1, extracted_text="Q1", marks=10)
    q2 = Question(id=q2_id, document_id=doc2_id, question_number="2", sequence=1, extracted_text="Q2", marks=None)

    qtm1 = QuestionTopicMap(question_id=q1_id, topic_id=t1_id, confidence=0.90, verification_status=VerificationStatus.VERIFIED)
    qtm1_sec = QuestionTopicMap(question_id=q1_id, topic_id=t3_id, confidence=0.76, verification_status=VerificationStatus.PENDING)
    qtm2 = QuestionTopicMap(question_id=q2_id, topic_id=t1_id, confidence=0.85, verification_status=VerificationStatus.VERIFIED)

    class StatsFakeDB:
        def __init__(self):
            self.added = []

        def get(self, model, ident):
            if model == Subject and ident == sub_id:
                return subject
            return None

        def scalar(self, stmt):
            s = str(stmt).lower()
            if "syllabus_versions" in s:
                return version
            if "subject_analysis_summaries" in s:
                return None
            return None

        def scalars(self, stmt):
            s = str(stmt).lower()
            class Res:
                def __init__(self, items):
                    self._items = items
                def all(self):
                    return self._items

            if "from units" in s:
                return Res([u1, u2])
            if "from topics" in s:
                # Inspect unit_id filter cleanly via compiled params
                params = stmt.compile().params
                if u1_id in params.values():
                    return Res([t1, t2])
                if u2_id in params.values():
                    return Res([t3])
                return Res([])
            if "from question_classifications" in s:
                return Res([])
            if "from question_similarities" in s:
                return Res([])
            if "from question_topic_map" in s:
                return Res([qtm1, qtm1_sec, qtm2])
            return Res([])

        def execute(self, stmt):
            s = str(stmt).lower()
            class Res:
                def __init__(self, rows):
                    self._rows = rows
                def all(self):
                    return self._rows

            if "from question_papers" in s and "from questions" not in s:
                return Res([(p1, doc1), (p2, doc2)])
            if "from questions" in s:
                return Res([(q1, doc1, p1), (q2, doc2, p2)])
            return Res([])

        def add(self, obj):
            self.added.append(obj)

        def commit(self):
            pass

        def refresh(self, obj):
            pass

    db = StatsFakeDB()
    summary = compute_subject_analysis(db, sub_id)

    # Only 1 of 3 official topics (t1) has VERIFIED QuestionTopicMap -> 33.3% (t3 is PENDING secondary, t2 has 0)
    assert summary.coverage_score == 33.3
    assert summary.recommendations["total_official_topics"] == 3
    assert summary.recommendations["appeared_topic_count"] == 2
    assert summary.recommendations["verified_covered_topics"] == 1

    # Unit 1 has both q1 (10M) and q2 (None marks) -> question_count=2, total_marks=10, marks_available=True
    # Unit 2 did NOT double-count q1 -> question_count=0, total_marks=0, marks_available=False
    unit1_stat = next(u for u in summary.unit_stats if u["unit_number"] == 1)
    unit2_stat = next(u for u in summary.unit_stats if u["unit_number"] == 2)
    assert unit1_stat["question_count"] == 2
    assert unit1_stat["questions_with_marks"] == 1
    assert unit1_stat["total_marks"] == 10
    assert unit1_stat["marks_available"] is True
    assert unit1_stat["marks_percentage"] == 100.0
    assert unit2_stat["question_count"] == 0
    assert unit2_stat["marks_available"] is False
    assert unit2_stat["marks_percentage"] == 0.0

    # Topics with 0 appearances get score=0.0 and INSUFFICIENT_DATA
    t2_insight = next(t for t in summary.topic_insights if t["topic_id"] == str(t2_id))
    assert t2_insight["priority_score"] == 0.0
    assert t2_insight["priority_category"] == "INSUFFICIENT_DATA"


def test_student_analysis_strips_sample_question_text():
    client = TestClient(app)
    student = _student_user()
    app.dependency_overrides[get_current_user] = lambda: student

    sub_id = uuid.uuid4()
    sub = Subject(id=sub_id, code="CS235AT", name="Operating Systems", active=True)
    profile = StudentProfile(id=uuid.uuid4(), user_id=student.id, student_name=student.full_name, profile_completed=True)
    summary = SubjectAnalysisSummary(
        id=uuid.uuid4(),
        subject_id=sub_id,
        total_papers=3,
        total_questions=10,
        coverage_score=50.0,
        unit_stats=[],
        topic_insights=[
            {
                "topic_id": str(uuid.uuid4()),
                "topic_title": "Virtual Memory",
                "unit_number": 4,
                "frequency": 3,
                "total_marks": 24,
                "priority_score": 80.0,
                "priority_category": "VERY_HIGH",
                "sample_questions": [{"question_number": "1a", "text": "SECRET QUESTION TEXT"}],
            }
        ],
        repeated_question_clusters=[{"source_text": "REPEAT TEXT"}],
        recommendations={"syllabus_status": "AVAILABLE", "frequent_repeats": [{"text": "REPEAT"}]},
    )

    from unittest.mock import patch

    class MockDB:
        def scalar(self, stmt):
            return summary

        def execute(self, stmt):
            class Res:
                def all(self):
                    return []
            return Res()

        def scalars(self, stmt):
            class Res:
                def all(self):
                    return []
            return Res()

    app.dependency_overrides[get_db] = lambda: MockDB()
    try:
        with patch.object(analysis_routes, "require_subject_access", return_value=(profile, sub)):
            res = client.get(f"/api/v1/student/analysis/{sub_id}")
        assert res.status_code == 200
        data = res.json()
        assert "sample_questions" not in data["topic_insights"][0]
        assert data["repeated_clusters"] == []
        assert data["repeated_question_count"] == 1
        assert data["recommendations"]["frequent_repeats"] == []
    finally:
        app.dependency_overrides.pop(get_current_user, None)
        app.dependency_overrides.pop(get_db, None)


def test_question_granularity_and_subtopic_cie_see_aggregation():
    assert _classify_question_granularity("1") == "top_level"
    assert _classify_question_granularity("4") == "top_level"
    assert _classify_question_granularity("1.a") == "subquestion"
    assert _classify_question_granularity("2.b") == "subquestion"
    assert _classify_question_granularity("1.10.a") == "subquestion"
    assert _classify_question_granularity("3c") == "subquestion"

    from app.models.syllabus import SyllabusVersion

    sub_id = uuid.uuid4()
    ver_id = uuid.uuid4()
    u2_id = uuid.uuid4()
    t2_id = uuid.uuid4()
    st1_id = uuid.uuid4()
    st2_id = uuid.uuid4()
    st3_id = uuid.uuid4()

    subject = Subject(id=sub_id, code="MA231TC", name="Linear Algebra and Probability Theory", active=True)
    version = SyllabusVersion(id=ver_id, subject_id=sub_id, version="2025", active=True)
    # Unit wrapper topic (same title as unit, 3 official subtopics)
    u2 = Unit(id=u2_id, subject_id=sub_id, syllabus_version_id=ver_id, order_index=2, title="Linear Algebra - II", duration_hours=9)
    t2 = Topic(id=t2_id, unit_id=u2_id, order_index=1, title="Linear Algebra - II", kind="SYLLABUS")
    st1 = Subtopic(id=st1_id, topic_id=t2_id, order_index=1, title="Inner products")
    st2 = Subtopic(id=st2_id, topic_id=t2_id, order_index=2, title="Gram-Schmidt process")
    st3 = Subtopic(id=st3_id, topic_id=t2_id, order_index=3, title="Singular value decomposition (SVD)")

    # 2 CIE papers + 1 SEE paper
    doc_cie1, doc_cie2, doc_see1 = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    p_cie1 = QuestionPaper(id=uuid.uuid4(), uploaded_document_id=doc_cie1, subject_id=sub_id, exam_type=ExamType.CIE, examination_year=2024, title="CIE 1")
    p_cie2 = QuestionPaper(id=uuid.uuid4(), uploaded_document_id=doc_cie2, subject_id=sub_id, exam_type=ExamType.CIE, examination_year=2024, title="CIE 2")
    p_see1 = QuestionPaper(id=uuid.uuid4(), uploaded_document_id=doc_see1, subject_id=sub_id, exam_type=ExamType.SEE, examination_year=2024, title="SEE 2024")
    d_cie1 = UploadedDocument(id=doc_cie1, subject_id=sub_id, original_filename="cie1.pdf", active=True)
    d_cie2 = UploadedDocument(id=doc_cie2, subject_id=sub_id, original_filename="cie2.pdf", active=True)
    d_see1 = UploadedDocument(id=doc_see1, subject_id=sub_id, original_filename="see1.pdf", active=True)

    # 1 CIE question + 3 SEE subquestions all in the single SEE paper mapped to SVD
    q_cie = Question(id=uuid.uuid4(), document_id=doc_cie1, question_number="2", sequence=1, extracted_text="Find Gram-Schmidt orthonormal basis", marks=8)
    q_see1 = Question(id=uuid.uuid4(), document_id=doc_see1, question_number="3.a", sequence=1, extracted_text="Compute Singular value decomposition (SVD) of A", marks=6)
    q_see2 = Question(id=uuid.uuid4(), document_id=doc_see1, question_number="3.b", sequence=2, extracted_text="Apply Singular value decomposition (SVD) rank approx", marks=6)
    q_see3 = Question(id=uuid.uuid4(), document_id=doc_see1, question_number="1.4", sequence=3, extracted_text="State property of SVD", marks=2)

    qtms = [
        QuestionTopicMap(question_id=q.id, topic_id=t2_id, confidence=0.9, verification_status=VerificationStatus.VERIFIED)
        for q in (q_cie, q_see1, q_see2, q_see3)
    ]

    class MathFakeDB:
        def __init__(self):
            self.added = []
        def get(self, model, ident):
            return subject if model == Subject and ident == sub_id else None
        def scalar(self, stmt):
            s = str(stmt).lower()
            if "syllabus_versions" in s:
                return version
            return None
        def scalars(self, stmt):
            s = str(stmt).lower()
            class Res:
                def __init__(self, items):
                    self._items = items
                def all(self):
                    return self._items
            if "from units" in s:
                return Res([u2])
            if "from topics" in s:
                return Res([t2])
            if "from subtopics" in s:
                return Res([st1, st2, st3])
            if "from question_topic_map" in s:
                return Res(qtms)
            return Res([])
        def execute(self, stmt):
            s = str(stmt).lower()
            class Res:
                def __init__(self, rows):
                    self._rows = rows
                def all(self):
                    return self._rows
            if "from question_papers" in s and "from questions" not in s:
                return Res([(p_cie1, d_cie1), (p_cie2, d_cie2), (p_see1, d_see1)])
            if "from questions" in s:
                return Res([(q_cie, d_cie1, p_cie1), (q_see1, d_see1, p_see1), (q_see2, d_see1, p_see1), (q_see3, d_see1, p_see1)])
            return Res([])
        def add(self, obj):
            self.added.append(obj)
        def commit(self):
            pass
        def refresh(self, obj):
            pass

    summary = compute_subject_analysis(MathFakeDB(), sub_id)
    rec = summary.recommendations
    assert rec["total_cie_papers"] == 2
    assert rec["total_see_papers"] == 1
    assert any("only 1 uploaded SEE paper" in note for note in rec["data_notes"])

    t_insight = summary.topic_insights[0]
    assert t_insight["is_unit_wrapper"] is True
    assert t_insight["cie_frequency"] == 1
    assert t_insight["cie_papers_appeared"] == 1
    assert t_insight["see_frequency"] == 3
    # Crucially: 3 SEE subquestions in 1 SEE paper => see_papers_appeared == 1 (never 3!)
    assert t_insight["see_papers_appeared"] == 1
    assert t_insight["top_level_question_count"] == 1
    assert t_insight["subquestion_count"] == 3

    subs = {st["title"]: st for st in t_insight["subtopics"]}
    assert subs["Inner products"]["frequency"] == 0
    assert subs["Inner products"]["priority_category"] == "INSUFFICIENT_DATA"
    assert subs["Gram-Schmidt process"]["cie_frequency"] == 1
    assert subs["Gram-Schmidt process"]["cie_papers_appeared"] == 1
    assert subs["Singular value decomposition (SVD)"]["see_frequency"] == 3
    assert subs["Singular value decomposition (SVD)"]["see_papers_appeared"] == 1
    assert subs["Singular value decomposition (SVD)"]["subquestion_count"] == 3
    assert subs["Singular value decomposition (SVD)"]["total_marks"] == 14
