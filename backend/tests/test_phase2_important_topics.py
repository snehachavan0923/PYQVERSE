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
from app.models.syllabus import Topic, Unit, VerificationStatus
from app.models.user import AccountStatus, UserRole
from app.services.ai_provider import RuleAndKeywordAIProvider
from app.services.pyq_statistics import (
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

    class MockBookmarkDB:
        def get(self, model, ident):
            if model == Topic and ident == topic_id:
                return topic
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
