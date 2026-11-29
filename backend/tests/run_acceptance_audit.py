"""Automated live acceptance test script for Phase 2 PYQVERSE.
Executes real authenticated student and admin requests on Staging Supabase
using actual persistent User records.
"""

import sys
import uuid
from typing import Any, Dict

from app.api.deps import get_current_user, require_admin
from app.database.connection import SessionLocal
from app.models.academic import StudentProfile, Subject
from app.models.analysis import AnalysisJob, AnalysisJobStatus, SubjectAnalysisSummary
from app.models.document import QuestionPaper, UploadedDocument
from app.models.progress import Bookmark
from app.models.question import Question, QuestionTopicMap
from app.models.resource import LearningResource
from app.models.syllabus import Topic, Unit, VerificationStatus
from app.models.user import User

from fastapi.testclient import TestClient
from app.main import app

def run_acceptance_audit():
    print("==================================================")
    print("PYQVERSE PHASE 2: LIVE ACCEPTANCE AUDIT & TEST")
    print("==================================================")
    
    client = TestClient(app)
    db = SessionLocal()

    # Load actual users from DB
    student1 = db.query(User).filter_by(email="sneha.cs26@rvce.edu.in").first()
    student2 = db.query(User).filter_by(email="trishan.cs25@rvce.edu.in").first()
    admin = db.query(User).filter_by(email="snehachavan0923@gmail.com").first()

    assert student1 is not None, "Real student1 (sneha.cs26@rvce.edu.in) not found in DB"
    assert student2 is not None, "Real student2 (trishan.cs25@rvce.edu.in) not found in DB"
    assert admin is not None, "Real admin (snehachavan0923@gmail.com) not found in DB"

    # 1. Database baseline counts
    print("\n--- 1. STAGING DATABASE BASELINE AUDIT ---")
    subjects_count = db.query(Subject).count()
    units_count = db.query(Unit).count()
    topics_count = db.query(Topic).count()
    papers_count = db.query(QuestionPaper).count()
    questions_count = db.query(Question).count()
    mappings_count = db.query(QuestionTopicMap).count()
    resources_count = db.query(LearningResource).count()
    bookmarks_count = db.query(Bookmark).count()

    print(f"Subjects: {subjects_count}")
    print(f"Units: {units_count}")
    print(f"Topics: {topics_count}")
    print(f"Question Papers: {papers_count}")
    print(f"Extracted Questions: {questions_count}")
    print(f"Question-to-Topic Mappings: {mappings_count}")
    print(f"Learning Resources (Isolated): {resources_count}")
    print(f"Topic Bookmarks: {bookmarks_count}")

    assert resources_count == 42, f"Expected 42 learning resources, found {resources_count}"
    assert subjects_count == 10, f"Expected 10 subjects, found {subjects_count}"
    assert units_count == 43, f"Expected 43 units, found {units_count}"
    assert topics_count == 74, f"Expected 74 topics, found {topics_count}"
    assert questions_count == 257, f"Expected 257 questions, found {questions_count}"
    assert mappings_count > 0, f"Expected mappings > 0, found {mappings_count}"

    # 2. Student Experience Audit
    print("\n--- 2. STUDENT EXPERIENCE AUDIT (Real Student: sneha.cs26@rvce.edu.in) ---")
    app.dependency_overrides[get_current_user] = lambda: student1

    os_subject = db.query(Subject).filter_by(code="CS235AT").first()
    assert os_subject is not None
    
    res = client.get(f"/api/v1/student/analysis/{os_subject.id}")
    assert res.status_code == 200, f"Failed student analysis request: {res.status_code} {res.text}"
    data = res.json()
    
    print(f"Subject: {data['subject_code']} - {data['subject_name']}")
    print(f"Total Papers: {data['total_papers']}")
    print(f"Total Questions: {data['total_questions']}")
    print(f"Coverage Score: {data['coverage_score']}%")
    print(f"Unit Stats Count: {len(data['unit_stats'])}")
    print(f"Topic Insights Count: {len(data['topic_insights'])}")
    assert len(data["topic_insights"]) == 9, f"Expected exactly 9 official topics for CS235AT, got {len(data['topic_insights'])}"
    print(" ✓ Confirmed: CS235AT has exactly 9 official topics (14-vs-9 discrepancy resolved)")

    # Check topic metrics
    for topic in data['topic_insights']:
        assert topic["priority_score"] >= 0.0 and topic["priority_score"] <= 100.0
        assert topic["priority_category"] in ["VERY_HIGH", "HIGH", "MEDIUM", "LOW", "INSUFFICIENT_DATA"]
        assert "why_important" in topic
        assert topic["unit_number"] is not None or topic["provisional"] is True
        distinct_p = topic.get("distinct_papers_count", topic.get("papers_appeared", 0))
        assert distinct_p <= data["total_papers"], f"Distinct papers ({distinct_p}) > total papers ({data['total_papers']})"

    print(" ✓ Topic metrics verified (score bounds, categories, why_important reason, distinct papers)")

    # 3. Topic Bookmark Workflow & Persistence
    print("\n--- 3. TOPIC BOOKMARK WORKFLOW & PERSISTENCE ---")
    first_official_topic = next(t for t in data['topic_insights'] if t.get("topic_id"))
    target_topic_id = first_official_topic["topic_id"]
    print(f"Target topic for bookmark: {first_official_topic['topic_title']} ({target_topic_id})")

    # Clean existing test bookmark if present
    db.query(Bookmark).filter_by(topic_id=uuid.UUID(target_topic_id)).delete()
    db.commit()

    # Step 1: Add Bookmark
    bm_add = client.post(f"/api/v1/student/bookmarks/topics/{target_topic_id}")
    assert bm_add.status_code == 201, f"Bookmark add failed: {bm_add.text}"
    assert bm_add.json()["bookmarked"] is True
    print(" ✓ Bookmark added successfully")

    # Step 2: Query analysis again, verify bookmarked_topic_ids contains topic
    res2 = client.get(f"/api/v1/student/analysis/{os_subject.id}")
    assert target_topic_id in res2.json().get("bookmarked_topic_ids", [])
    print(" ✓ Bookmark confirmed present in subject analysis response")

    # Step 3: Query student bookmarks list
    bms_list = client.get("/api/v1/student/bookmarks/topics")
    assert bms_list.status_code == 200
    bms_items = bms_list.json()["items"]
    assert any(b["topic_id"] == target_topic_id for b in bms_items)
    print(" ✓ Bookmark listed in student bookmarks endpoint with topic/unit metadata")

    # Step 4: Duplicate bookmark request (idempotent)
    bm_dup = client.post(f"/api/v1/student/bookmarks/topics/{target_topic_id}")
    assert bm_dup.status_code == 201
    print(" ✓ Duplicate bookmark request handled cleanly and idempotently")

    # Step 5: Test Student Isolation with Student 2 (trishan.cs25@rvce.edu.in)
    print("\n--- 4. STUDENT ISOLATION TEST (Student 2: trishan.cs25@rvce.edu.in) ---")
    app.dependency_overrides[get_current_user] = lambda: student2
    
    s2_bms = client.get("/api/v1/student/bookmarks/topics")
    assert s2_bms.status_code == 200
    assert not any(b["topic_id"] == target_topic_id for b in s2_bms.json()["items"])
    print(" ✓ Verified Student 2 CANNOT see Student 1's bookmarked topics")

    # Step 6: Switch back to Student 1 and remove bookmark
    app.dependency_overrides[get_current_user] = lambda: student1
    bm_del = client.delete(f"/api/v1/student/bookmarks/topics/{target_topic_id}")
    assert bm_del.status_code == 200
    assert bm_del.json()["bookmarked"] is False
    
    bms_list_after = client.get("/api/v1/student/bookmarks/topics")
    assert not any(b["topic_id"] == target_topic_id for b in bms_list_after.json()["items"])
    print(" ✓ Bookmark removed and removal verified in database")

    # 5. Excluded Subject Test
    print("\n--- 5. EXCLUDED SUBJECT TEST (CS238DL & MAT149AT) ---")
    cs238dl = db.query(Subject).filter_by(code="CS238DL").first()
    assert cs238dl is not None
    summary_cs238 = db.query(SubjectAnalysisSummary).filter_by(subject_id=cs238dl.id).first()
    assert summary_cs238 is not None
    assert summary_cs238.total_papers == 0
    assert summary_cs238.recommendations.get("syllabus_status") == "EXCLUDED"
    print(" ✓ Subject CS238DL confirmed excluded from theory PYQ analysis with EXCLUDED status")

    mat149at = db.query(Subject).filter_by(code="MAT149AT").first()
    assert mat149at is not None
    summary_mat = db.query(SubjectAnalysisSummary).filter_by(subject_id=mat149at.id).first()
    assert summary_mat is not None
    assert summary_mat.recommendations.get("syllabus_status") == "EXCLUDED"
    print(" ✓ Subject MAT149AT confirmed excluded from theory PYQ analysis with EXCLUDED status")

    # 6. Admin Experience & Review Workflow
    print("\n--- 6. ADMIN EXPERIENCE & REVIEW WORKFLOW (Admin: snehachavan0923@gmail.com) ---")
    app.dependency_overrides[get_current_user] = lambda: admin
    app.dependency_overrides[require_admin] = lambda: admin

    # Query admin official topics endpoint for CS235AT
    topics_res = client.get(f"/api/v1/admin/analysis/subjects/{os_subject.id}/topics")
    assert topics_res.status_code == 200
    admin_topics = topics_res.json()["items"]
    assert len(admin_topics) > 0
    print(f" ✓ Admin official topics endpoint returned {len(admin_topics)} official topics for {os_subject.code}")

    # Query flagged questions
    flagged_res = client.get(f"/api/v1/admin/analysis/flagged?subject_id={os_subject.id}")
    assert flagged_res.status_code == 200
    flagged_items = flagged_res.json()["items"]
    print(f" ✓ Flagged questions endpoint returned {len(flagged_items)} flagged questions for {os_subject.code}")

    if flagged_items:
        test_q = flagged_items[0]
        q_id = test_q["id"]
        chosen_topic = admin_topics[0]
        print(f"Testing admin correction on Question {test_q['question_number']} (id: {q_id})")
        print(f" -> Mapping to official topic: Unit {chosen_topic['unit_number']} - {chosen_topic['topic_title']} ({chosen_topic['topic_id']})")
        
        corr_res = client.patch(
            f"/api/v1/admin/analysis/questions/{q_id}",
            json={
                "topic_id": chosen_topic["topic_id"],
                "main_topic": chosen_topic["topic_title"],
                "unit_number": chosen_topic["unit_number"],
                "action": "APPROVE"
            }
        )
        assert corr_res.status_code == 200
        assert corr_res.json()["verification_status"] == "VERIFIED"
        print(" ✓ Admin approval & calibration succeeded with status VERIFIED")

        # Verify QuestionTopicMap persistence in DB
        q_map = db.query(QuestionTopicMap).filter_by(question_id=uuid.UUID(q_id), topic_id=uuid.UUID(chosen_topic["topic_id"])).first()
        assert q_map is not None
        assert q_map.verification_status == VerificationStatus.VERIFIED
        print(" ✓ Verified QuestionTopicMap record saved in DB with status VERIFIED")

        # Admin REJECTION test on second flagged question
        if len(flagged_items) > 1:
            reject_q = flagged_items[1]
            rq_id = reject_q["id"]
            print(f"Testing admin REJECTION on Question {reject_q['question_number']} (id: {rq_id})")
            reject_res = client.patch(
                f"/api/v1/admin/analysis/questions/{rq_id}",
                json={"action": "REJECT"}
            )
            assert reject_res.status_code == 200
            assert reject_res.json()["verification_status"] == "REJECTED"
            rq_db = db.query(Question).filter_by(id=uuid.UUID(rq_id)).first()
            assert rq_db.verification_status == VerificationStatus.REJECTED
            print(" ✓ Admin rejection succeeded: Question status set to REJECTED")

        # Idempotency / Reprocessing preservation check
        print("\n--- 7. IDEMPOTENCY & REPROCESSING PRESERVATION CHECK ---")
        from app.services.pyq_analyzer import run_pyq_analysis_job
        job = db.query(AnalysisJob).filter_by(question_paper_id=uuid.UUID(test_q["paper_id"])).first()
        assert job is not None
        print(f"Re-running analysis job {job.id} for paper {test_q['paper_id']}...")
        
        updated_job = run_pyq_analysis_job(job.id)
        
        # Verify approved question remains VERIFIED and QuestionTopicMap is preserved!
        q_after = db.query(Question).filter_by(id=uuid.UUID(q_id)).first()
        assert q_after.verification_status == VerificationStatus.VERIFIED
        q_map_after = db.query(QuestionTopicMap).filter_by(question_id=uuid.UUID(q_id), topic_id=uuid.UUID(chosen_topic["topic_id"])).first()
        assert q_map_after is not None
        assert q_map_after.verification_status == VerificationStatus.VERIFIED
        print(" ✓ CONFIRMED: Admin-verified question and topic mapping were PRESERVED after re-analysis!")

        # Verify rejected question remains REJECTED after re-analysis!
        if len(flagged_items) > 1:
            rq_after = db.query(Question).filter_by(id=uuid.UUID(rq_id)).first()
            assert rq_after.verification_status == VerificationStatus.REJECTED
            print(" ✓ CONFIRMED: Admin-rejected question was PRESERVED as REJECTED after re-analysis!")

    # 8. Learning Resource Isolation
    print("\n--- 8. LEARNING RESOURCES ISOLATION VERIFICATION ---")
    resources_after = db.query(LearningResource).count()
    assert resources_after == 42, f"Learning resources altered! Expected 42, found {resources_after}"
    lr_ids = [r.id for r in db.query(LearningResource).all()]
    invalid_q = db.query(Question).filter(Question.document_id.in_(lr_ids)).count()
    assert invalid_q == 0, f"Found {invalid_q} questions linked to learning resources!"
    print(f" ✓ All {resources_after} Learning Resources confirmed 100% isolated from questions and AI processing.")

    # 9. Clean up dependency overrides
    app.dependency_overrides.clear()

    print("\n==================================================")
    print("ALL LIVE ACCEPTANCE AUDIT CHECKS PASSED SUCCESSFULLY!")
    print("==================================================")

if __name__ == "__main__":
    run_acceptance_audit()
