import { useCallback, useEffect, useState, useMemo } from 'react'
import { useAuth } from '../context/AuthContext'
import { useStudentSubjects } from '../hooks/useStudentSubjects'
import { errorDetail } from '../services/authApi'
import {
  getStudentAnalysis,
  bookmarkTopic,
  removeTopicBookmark,
  listBookmarkedTopics,
  updateTopicProgress,
  type StudentSubjectAnalysisResult,
  type TopicInsightItem,
  type BookmarkedTopicItem,
} from '../services/analysisApi'
import PageHeader from '../components/PageHeader'
import EmptyState from '../components/EmptyState'
import { LoadingState, ErrorState } from '../components/PageState'
import notifications from '../services/notification'

const LEARNING_OPTIONS = [
  { value: 'NOT_STARTED', label: 'Not started' },
  { value: 'LEARNING', label: 'Learning' },
  { value: 'LEARNED', label: 'Learned' },
  { value: 'NEEDS_REVISION', label: 'Needs revision' },
]

function topicKey(topic: TopicInsightItem) {
  if (topic.topic_key) return topic.topic_key
  return (
    topic.topic_title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 120) || 'general-topic'
  )
}

function getPriorityBadge(category: TopicInsightItem['priority_category'], label?: string) {
  const displayLabel = label || category.replace(/_/g, ' ')
  switch (category) {
    case 'VERY_HIGH':
      return (
        <span
          style={{
            backgroundColor: 'rgba(16, 185, 129, 0.15)',
            color: '#10b981',
            border: '1px solid rgba(16, 185, 129, 0.35)',
            fontSize: '0.72rem',
            fontWeight: 700,
            padding: '0.2rem 0.55rem',
            borderRadius: '9999px',
            letterSpacing: '0.04em',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.35rem',
          }}
        >
          <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#10b981' }} />
          {displayLabel}
        </span>
      )
    case 'HIGH':
      return (
        <span
          style={{
            backgroundColor: 'rgba(168, 85, 247, 0.15)',
            color: '#c084fc',
            border: '1px solid rgba(168, 85, 247, 0.35)',
            fontSize: '0.72rem',
            fontWeight: 700,
            padding: '0.2rem 0.55rem',
            borderRadius: '9999px',
            letterSpacing: '0.04em',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.35rem',
          }}
        >
          <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#a855f7' }} />
          {displayLabel}
        </span>
      )
    case 'MEDIUM':
      return (
        <span
          style={{
            backgroundColor: 'rgba(56, 189, 248, 0.15)',
            color: '#38bdf8',
            border: '1px solid rgba(56, 189, 248, 0.35)',
            fontSize: '0.72rem',
            fontWeight: 600,
            padding: '0.2rem 0.55rem',
            borderRadius: '9999px',
            letterSpacing: '0.04em',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.35rem',
          }}
        >
          <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#38bdf8' }} />
          {displayLabel}
        </span>
      )
    case 'LOW':
      return (
        <span
          style={{
            backgroundColor: 'rgba(148, 163, 184, 0.12)',
            color: '#94a3b8',
            border: '1px solid rgba(148, 163, 184, 0.25)',
            fontSize: '0.72rem',
            fontWeight: 600,
            padding: '0.2rem 0.55rem',
            borderRadius: '9999px',
            letterSpacing: '0.04em',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.35rem',
          }}
        >
          {displayLabel}
        </span>
      )
    default:
      return (
        <span
          style={{
            backgroundColor: 'rgba(245, 158, 11, 0.15)',
            color: '#fbbf24',
            border: '1px solid rgba(245, 158, 11, 0.35)',
            fontSize: '0.72rem',
            fontWeight: 600,
            padding: '0.2rem 0.55rem',
            borderRadius: '9999px',
            letterSpacing: '0.04em',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.35rem',
          }}
        >
          {displayLabel}
        </span>
      )
  }
}

export default function StudentPyqInsights() {
  const { session } = useAuth()
  const subjects = useStudentSubjects()
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('')
  const [analysis, setAnalysis] = useState<StudentSubjectAnalysisResult | null>(null)
  const [bookmarkedTopics, setBookmarkedTopics] = useState<BookmarkedTopicItem[]>([])
  const [bookmarkedTopicIds, setBookmarkedTopicIds] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [savingTopic, setSavingTopic] = useState<string | null>(null)
  const [selectedUnit, setSelectedUnit] = useState<string>('ALL')
  const [selectedPriority, setSelectedPriority] = useState<string>('ALL')
  const [searchQuery, setSearchQuery] = useState<string>('')

  useEffect(() => {
    if (!selectedSubjectId && subjects && subjects.length > 0) {
      setSelectedSubjectId(subjects[0].id)
    }
  }, [subjects, selectedSubjectId])

  const loadTopicBookmarks = useCallback(() => {
    if (typeof listBookmarkedTopics !== 'function') return
    listBookmarkedTopics(session)
      .then((data) => {
        setBookmarkedTopics(data.items)
        setBookmarkedTopicIds(new Set(data.items.map((b) => b.topic_id)))
      })
      .catch(() => {
        setBookmarkedTopics([])
      })
  }, [session])

  const loadAnalysis = useCallback(() => {
    if (!selectedSubjectId) return
    setLoading(true)
    setError('')
    getStudentAnalysis(session, selectedSubjectId)
      .then((data) => {
        setAnalysis(data)
        if (data.bookmarked_topic_ids) {
          setBookmarkedTopicIds(new Set(data.bookmarked_topic_ids))
        }
        loadTopicBookmarks()
      })
      .catch((err) => setError(errorDetail(err, 'Unable to load PYQ topic insights for this subject')))
      .finally(() => setLoading(false))
  }, [session, selectedSubjectId, loadTopicBookmarks])

  useEffect(() => {
    loadAnalysis()
  }, [loadAnalysis])

  const setTopicStatus = async (topic: TopicInsightItem, status: string) => {
    const key = topicKey(topic)
    setSavingTopic(key)
    try {
      if (typeof updateTopicProgress === 'function') {
        await updateTopicProgress(session, selectedSubjectId, key, {
          status,
          topic_title: topic.topic_title,
        })
      }
      setAnalysis((current) =>
        current
          ? {
              ...current,
              topic_insights: current.topic_insights.map((item) =>
                topicKey(item) === key ? { ...item, learning_status: status } : item,
              ),
            }
          : current,
      )
      notifications.success('Topic learning status updated')
    } catch (err) {
      notifications.error(errorDetail(err, 'Failed to update topic progress'))
    } finally {
      setSavingTopic(null)
    }
  }

  const toggleTopicBookmark = async (topic: TopicInsightItem) => {
    if (!topic.topic_id) {
      notifications.error('This provisional topic is not yet linked to an official syllabus topic.')
      return
    }
    const topicId = topic.topic_id
    const isBookmarked = bookmarkedTopicIds.has(topicId)
    try {
      if (isBookmarked) {
        await removeTopicBookmark(session, topicId)
        setBookmarkedTopicIds((prev) => {
          const next = new Set(prev)
          next.delete(topicId)
          return next
        })
        setBookmarkedTopics((prev) => prev.filter((b) => b.topic_id !== topicId))
        notifications.success(`Removed "${topic.topic_title}" from bookmarks`)
      } else {
        await bookmarkTopic(session, topicId)
        setBookmarkedTopicIds((prev) => new Set([...prev, topicId]))
        loadTopicBookmarks()
        notifications.success(`Bookmarked "${topic.topic_title}" for revision`)
      }
    } catch (err) {
      notifications.error(errorDetail(err, 'Failed to update topic bookmark'))
    }
  }

  const filteredTopics = useMemo(() => {
    if (!analysis) return []
    return analysis.topic_insights.filter((topic) => {
      // Unit filter
      if (selectedUnit !== 'ALL') {
        if (selectedUnit === 'UNMAPPED' && topic.unit_number !== null) return false
        if (selectedUnit !== 'UNMAPPED' && String(topic.unit_number) !== selectedUnit) return false
      }
      // Priority filter
      if (selectedPriority !== 'ALL' && topic.priority_category !== selectedPriority) {
        return false
      }
      // Search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim()
        const matchTitle = topic.topic_title.toLowerCase().includes(q)
        const matchUnit = (topic.unit_title || '').toLowerCase().includes(q)
        const matchReason = (topic.why_important || '').toLowerCase().includes(q)
        if (!matchTitle && !matchUnit && !matchReason) return false
      }
      return true
    })
  }, [analysis, selectedUnit, selectedPriority, searchQuery])

  const availableUnits = useMemo(() => {
    if (!analysis) return []
    const unitsMap = new Map<number, string>()
    analysis.unit_stats.forEach((u) => {
      unitsMap.set(u.unit_number, u.title)
    })
    return Array.from(unitsMap.entries()).sort((a, b) => a[0] - b[0])
  }, [analysis])

  const selectedSubject = subjects.find((s) => s.id === selectedSubjectId)
  const isExcludedSubject =
    selectedSubject?.code === 'CS238DL' ||
    selectedSubject?.code === 'MAT149AT' ||
    analysis?.recommendations?.syllabus_status === 'EXCLUDED'

  const dataAvailability =
    analysis?.data_availability || (analysis && analysis.total_questions > 0 ? 'AVAILABLE' : 'NO_QUESTIONS')
  const syllabusStatus =
    analysis?.syllabus_status || analysis?.recommendations?.syllabus_status || 'AVAILABLE'
  const coverageAvailable =
    syllabusStatus === 'AVAILABLE' &&
    analysis?.coverage_score !== null &&
    analysis?.coverage_score !== undefined

  // Subject-specific bookmarks
  const subjectBookmarkedTopics = useMemo(() => {
    return bookmarkedTopics.filter((b) => b.subject_id === selectedSubjectId)
  }, [bookmarkedTopics, selectedSubjectId])

  return (
    <section className="dashboard-page">
      <PageHeader
        eyebrow="Study What's Actually Asked"
        title="Important Topics & Syllabus Analysis"
        description="Official syllabus topics ranked by historical examination frequency, marks weightage, and recency from verified past papers. Designed for focused exam preparation."
      />

      {/* Subject Selector Bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '1rem',
          backgroundColor: 'rgba(15, 23, 42, 0.75)',
          padding: '1rem 1.25rem',
          borderRadius: '10px',
          border: '1px solid rgba(255, 255, 255, 0.1)',
          backdropFilter: 'blur(8px)',
          marginBottom: '1.5rem',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap' }}>
          <label htmlFor="subject-select" style={{ fontWeight: 600, color: '#f1f5f9', fontSize: '0.95rem' }}>
            Select Subject:
          </label>
          <select
            id="subject-select"
            value={selectedSubjectId}
            onChange={(e) => setSelectedSubjectId(e.target.value)}
            style={{
              backgroundColor: '#1e293b',
              color: '#f8fafc',
              border: '1px solid rgba(99, 102, 241, 0.3)',
              borderRadius: '8px',
              padding: '0.55rem 1rem',
              fontSize: '0.95rem',
              minWidth: '280px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} — {s.name}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={loadAnalysis}
          className="content-btn is-secondary"
          style={{ padding: '0.45rem 1rem', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}
        >
          <span>↻</span> Refresh Analysis
        </button>
      </div>

      {loading && <LoadingState label="Computing topic priority scores and exam weightage..." />}

      {error && !loading && <ErrorState message={error} onRetry={loadAnalysis} />}

      {!loading && !error && analysis && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.75rem' }}>
          {/* Excluded Subject Notice */}
          {isExcludedSubject && (
            <div
              style={{
                backgroundColor: 'rgba(56, 189, 248, 0.08)',
                border: '1px solid rgba(56, 189, 248, 0.25)',
                borderRadius: '10px',
                padding: '1.25rem',
                color: '#bae6fd',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 700, fontSize: '1rem', color: '#38bdf8' }}>
                <span>ℹ</span> Theory Examination Exemption
              </div>
              <p style={{ marginTop: '0.4rem', fontSize: '0.9rem', color: '#e0f2fe', lineHeight: 1.5 }}>
                {selectedSubject?.code === 'CS238DL'
                  ? 'CS238DL (Applied Design Thinking Lab) is a hands-on practical studio and lab course. It does not conduct written theory question paper examinations.'
                  : 'MAT149AT is an audit bridge course in mathematics without standard semester theory PYQ analysis.'}
              </p>
            </div>
          )}

          {/* Insufficient / No Questions Notice */}
          {!isExcludedSubject && dataAvailability === 'NO_QUESTIONS' && (
            <div
              style={{
                backgroundColor: 'rgba(100, 116, 139, 0.12)',
                border: '1px solid rgba(148, 163, 184, 0.3)',
                borderRadius: '10px',
                padding: '1.25rem',
                color: '#cbd5e1',
              }}
            >
              <strong style={{ color: '#f1f5f9' }}>No examination papers indexed yet for this subject.</strong>
              <p style={{ marginTop: '0.3rem', fontSize: '0.85rem', color: '#94a3b8' }}>
                Question papers uploaded by faculty/admin will appear here automatically once processed.
              </p>
            </div>
          )}

          {/* Preliminary Notice */}
          {!isExcludedSubject && analysis.recommendations?.insufficient_data && (
            <div
              style={{
                backgroundColor: 'rgba(245, 158, 11, 0.1)',
                border: '1px solid rgba(245, 158, 11, 0.3)',
                borderRadius: '8px',
                padding: '0.85rem 1.25rem',
                color: '#fde68a',
                fontSize: '0.88rem',
              }}
            >
              <strong>Preliminary Priority Signal:</strong> Only {analysis.total_papers} paper(s) indexed for this subject. As more exam cycles are uploaded, priority confidence increases.
            </div>
          )}

          {/* High-Level Statistical Overview Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
            <div className="admin-content-card" style={{ padding: '1.25rem' }}>
              <div style={{ color: '#94a3b8', fontSize: '0.82rem', marginBottom: '0.35rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Analysed Papers
              </div>
              <div style={{ fontSize: '1.85rem', fontWeight: 800, color: '#f8fafc' }}>{analysis.total_papers}</div>
              <div style={{ color: '#64748b', fontSize: '0.8rem', marginTop: '0.2rem' }}>CIE & SEE Exam Cycles</div>
            </div>

            <div className="admin-content-card" style={{ padding: '1.25rem' }}>
              <div style={{ color: '#94a3b8', fontSize: '0.82rem', marginBottom: '0.35rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Questions Analyzed
              </div>
              <div style={{ fontSize: '1.85rem', fontWeight: 800, color: '#f8fafc' }}>{analysis.total_questions}</div>
              <div style={{ color: '#64748b', fontSize: '0.8rem', marginTop: '0.2rem' }}>Mapped to Official Syllabus</div>
            </div>

            <div className="admin-content-card" style={{ padding: '1.25rem' }}>
              <div style={{ color: '#94a3b8', fontSize: '0.82rem', marginBottom: '0.35rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Syllabus Topics Tracked
              </div>
              <div style={{ fontSize: '1.85rem', fontWeight: 800, color: '#a855f7' }}>
                {analysis.topics_discovered ?? analysis.topic_insights.length}
              </div>
              <div style={{ color: '#64748b', fontSize: '0.8rem', marginTop: '0.2rem' }}>Official Curriculum Topics</div>
            </div>

            <div className="admin-content-card" style={{ padding: '1.25rem' }}>
              <div style={{ color: '#94a3b8', fontSize: '0.82rem', marginBottom: '0.35rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Repeated Question Evidence
              </div>
              <div style={{ fontSize: '1.85rem', fontWeight: 800, color: '#34d399' }}>
                {analysis.repeated_question_count ?? analysis.repeated_clusters?.length ?? 0}
              </div>
              <div style={{ color: '#64748b', fontSize: '0.8rem', marginTop: '0.2rem' }}>Exact or Reworded Matches</div>
            </div>

            <div className="admin-content-card" style={{ padding: '1.25rem' }}>
              <div style={{ color: '#94a3b8', fontSize: '0.82rem', marginBottom: '0.35rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Syllabus Exam Coverage
              </div>
              <div style={{ fontSize: '1.85rem', fontWeight: 800, color: coverageAvailable ? '#10b981' : '#94a3b8' }}>
                {coverageAvailable ? `${analysis.coverage_score}%` : 'Pending'}
              </div>
              {coverageAvailable && (
                <div style={{ backgroundColor: 'rgba(255,255,255,0.08)', height: '6px', borderRadius: '3px', marginTop: '0.5rem', overflow: 'hidden' }}>
                  <div style={{ width: `${analysis.coverage_score}%`, height: '100%', backgroundColor: '#10b981', borderRadius: '3px' }} />
                </div>
              )}
            </div>
          </div>

          {/* Unit-wise Marks Distribution Progress Bars */}
          {analysis.unit_stats && analysis.unit_stats.length > 0 && (
            <div className="admin-content-card">
              <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: '#f8fafc', marginBottom: '0.3rem' }}>
                Unit-wise Weightage & Marks Distribution
              </h2>
              <p style={{ color: '#94a3b8', fontSize: '0.82rem', marginBottom: '1.25rem' }}>
                Calculated strictly from marks extracted from examination question papers.
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1rem' }}>
                {analysis.unit_stats.map((u) => (
                  <div
                    key={u.unit_number}
                    style={{
                      backgroundColor: 'rgba(30, 41, 59, 0.5)',
                      border: '1px solid rgba(255, 255, 255, 0.08)',
                      borderRadius: '8px',
                      padding: '1rem',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.5rem',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                      <span style={{ fontWeight: 600, color: '#f1f5f9', fontSize: '0.9rem' }}>
                        Unit {u.unit_number}: {u.title}
                      </span>
                      <span style={{ color: '#a855f7', fontWeight: 700, fontSize: '0.95rem', whiteSpace: 'nowrap' }}>
                        {u.marks_percentage}%
                      </span>
                    </div>
                    <div style={{ backgroundColor: 'rgba(255,255,255,0.08)', height: '8px', borderRadius: '4px', overflow: 'hidden' }}>
                      <div
                        style={{
                          width: `${Math.min(u.marks_percentage, 100)}%`,
                          height: '100%',
                          backgroundColor: '#6366f1',
                          borderRadius: '4px',
                        }}
                      />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: '#94a3b8' }}>
                      <span>{u.question_count} questions</span>
                      <span>{u.total_marks} marks total</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Study First Recommendations */}
          {analysis.recommendations?.study_first && analysis.recommendations.study_first.length > 0 && (
            <div className="admin-content-card" style={{ borderLeft: '4px solid #10b981' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.35rem' }}>
                <span style={{ color: '#10b981', fontSize: '1.1rem' }}>★</span>
                <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: '#f8fafc' }}>
                  Top Priority Topics to Study First
                </h2>
              </div>
              <p style={{ color: '#94a3b8', fontSize: '0.82rem', marginBottom: '1rem' }}>
                Based on highest recurring paper appearance frequency, marks yield, and repeat patterns.
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '0.85rem' }}>
                {analysis.recommendations.study_first.map((item, idx) => (
                  <div
                    key={idx}
                    style={{
                      backgroundColor: 'rgba(16, 185, 129, 0.05)',
                      border: '1px solid rgba(16, 185, 129, 0.2)',
                      borderRadius: '8px',
                      padding: '0.85rem 1rem',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <div>
                      <div style={{ color: '#f1f5f9', fontWeight: 600, fontSize: '0.9rem' }}>{item.topic_title}</div>
                      <div style={{ color: '#94a3b8', fontSize: '0.78rem', marginTop: '0.2rem' }}>
                        {item.unit_number ? `Unit ${item.unit_number}` : ''} {item.unit_title ? `— ${item.unit_title}` : ''}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <span style={{ fontSize: '1.1rem', fontWeight: 700, color: '#10b981' }}>{item.priority_score}</span>
                      <span style={{ fontSize: '0.75rem', color: '#64748b' }}>/100</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Main Topic Importance & Exam Frequency Section */}
          <div className="admin-content-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem', marginBottom: '1.25rem' }}>
              <div>
                <h2 style={{ fontSize: '1.25rem', fontWeight: 700, color: '#f8fafc' }}>
                  Important Syllabus Topics & Priority Index
                </h2>
                <p style={{ color: '#94a3b8', fontSize: '0.85rem', marginTop: '0.2rem' }}>
                  Every official topic is scored using 40% paper frequency, 30% marks yield, 20% recency, and 10% repeat evidence.
                </p>
              </div>

              {/* Search & Filter Controls */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', alignItems: 'center' }}>
                {/* Search input */}
                <input
                  type="text"
                  placeholder="Filter topics..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{
                    backgroundColor: '#1e293b',
                    color: '#f8fafc',
                    border: '1px solid rgba(255, 255, 255, 0.12)',
                    borderRadius: '6px',
                    padding: '0.4rem 0.75rem',
                    fontSize: '0.82rem',
                    width: '180px',
                  }}
                />

                {/* Priority Filter */}
                <select
                  aria-label="Filter by Priority"
                  value={selectedPriority}
                  onChange={(e) => setSelectedPriority(e.target.value)}
                  style={{
                    backgroundColor: '#1e293b',
                    color: '#f8fafc',
                    border: '1px solid rgba(255, 255, 255, 0.12)',
                    borderRadius: '6px',
                    padding: '0.4rem 0.65rem',
                    fontSize: '0.82rem',
                    cursor: 'pointer',
                  }}
                >
                  <option value="ALL">All Priorities</option>
                  <option value="VERY_HIGH">Must Study</option>
                  <option value="HIGH">High Priority</option>
                  <option value="MEDIUM">Medium Priority</option>
                  <option value="LOW">Low Frequency</option>
                  <option value="INSUFFICIENT_DATA">Insufficient Data</option>
                </select>

                {/* Unit Filter */}
                <select
                  aria-label="Filter by Unit"
                  value={selectedUnit}
                  onChange={(e) => setSelectedUnit(e.target.value)}
                  style={{
                    backgroundColor: '#1e293b',
                    color: '#f8fafc',
                    border: '1px solid rgba(255, 255, 255, 0.12)',
                    borderRadius: '6px',
                    padding: '0.4rem 0.65rem',
                    fontSize: '0.82rem',
                    cursor: 'pointer',
                  }}
                >
                  <option value="ALL">All Units</option>
                  {availableUnits.map(([num, title]) => (
                    <option key={num} value={String(num)}>
                      Unit {num}: {title.slice(0, 30)}
                    </option>
                  ))}
                  <option value="UNMAPPED">Unmapped</option>
                </select>
              </div>
            </div>

            {filteredTopics.length === 0 ? (
              <EmptyState
                title="No Matching Topics"
                description={
                  searchQuery || selectedUnit !== 'ALL' || selectedPriority !== 'ALL'
                    ? 'Try adjusting your unit or priority filters to see more topics.'
                    : 'No topics are available for this subject yet.'
                }
              />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                {filteredTopics.map((topic) => {
                  const key = topicKey(topic)
                  const learningStatus = topic.learning_status || 'NOT_STARTED'
                  const isBookmarked = topic.topic_id ? bookmarkedTopicIds.has(topic.topic_id) : false

                  return (
                    <div
                      key={key}
                      style={{
                        backgroundColor: 'rgba(30, 41, 59, 0.65)',
                        border: isBookmarked
                          ? '1px solid rgba(234, 179, 8, 0.4)'
                          : '1px solid rgba(255, 255, 255, 0.08)',
                        borderRadius: '10px',
                        padding: '1.25rem',
                        transition: 'border-color 0.2s ease, transform 0.2s ease',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem' }}>
                        {/* Topic Header & Unit */}
                        <div style={{ flex: '1 1 320px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', marginBottom: '0.35rem' }}>
                            <span style={{ fontWeight: 700, color: '#f8fafc', fontSize: '1.1rem' }}>
                              {topic.topic_title}
                            </span>
                            {getPriorityBadge(topic.priority_category, topic.priority_label)}
                            {topic.provisional && (
                              <span
                                style={{
                                  backgroundColor: 'rgba(148, 163, 184, 0.15)',
                                  color: '#cbd5e1',
                                  fontSize: '0.7rem',
                                  padding: '0.2rem 0.45rem',
                                  borderRadius: '4px',
                                }}
                              >
                                Provisional
                              </span>
                            )}
                          </div>

                          <div style={{ color: '#94a3b8', fontSize: '0.82rem', marginBottom: '0.65rem' }}>
                            {topic.unit_number !== null
                              ? `Unit ${topic.unit_number}${topic.unit_title ? ` — ${topic.unit_title}` : ''}`
                              : 'General Syllabus Topic'}
                          </div>

                          {/* Historical Evidence Box */}
                          {topic.why_important && (
                            <div
                              style={{
                                backgroundColor: 'rgba(15, 23, 42, 0.6)',
                                borderLeft: '3px solid #6366f1',
                                borderRadius: '4px',
                                padding: '0.6rem 0.85rem',
                                color: '#cbd5e1',
                                fontSize: '0.82rem',
                                lineHeight: 1.45,
                                marginBottom: '0.85rem',
                              }}
                            >
                              <strong style={{ color: '#c7d2fe' }}>Historical Evidence: </strong>
                              {topic.why_important}
                            </div>
                          )}

                          {/* Key Metrics Grid */}
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', fontSize: '0.78rem' }}>
                            <div
                              style={{
                                backgroundColor: 'rgba(15, 23, 42, 0.5)',
                                border: '1px solid rgba(255, 255, 255, 0.06)',
                                borderRadius: '6px',
                                padding: '0.35rem 0.65rem',
                                color: '#e2e8f0',
                              }}
                            >
                              <span style={{ color: '#94a3b8' }}>Exam Appearances: </span>
                              <strong style={{ color: '#60a5fa' }}>
                                {topic.distinct_papers_count ?? topic.papers_appeared ?? 0}
                              </strong>{' '}
                              of {analysis.total_papers} papers
                            </div>

                            <div
                              style={{
                                backgroundColor: 'rgba(15, 23, 42, 0.5)',
                                border: '1px solid rgba(255, 255, 255, 0.06)',
                                borderRadius: '6px',
                                padding: '0.35rem 0.65rem',
                                color: '#e2e8f0',
                              }}
                            >
                              <span style={{ color: '#94a3b8' }}>Questions: </span>
                              <strong style={{ color: '#f8fafc' }}>{topic.frequency}</strong>
                            </div>

                            <div
                              style={{
                                backgroundColor: 'rgba(15, 23, 42, 0.5)',
                                border: '1px solid rgba(255, 255, 255, 0.06)',
                                borderRadius: '6px',
                                padding: '0.35rem 0.65rem',
                                color: '#e2e8f0',
                              }}
                            >
                              <span style={{ color: '#94a3b8' }}>Marks Yield: </span>
                              <strong style={{ color: '#34d399' }}>{topic.total_marks}M</strong>
                              {topic.avg_marks ? ` (avg ${topic.avg_marks}M)` : ''}
                            </div>

                            <div
                              style={{
                                backgroundColor: 'rgba(15, 23, 42, 0.5)',
                                border: '1px solid rgba(255, 255, 255, 0.06)',
                                borderRadius: '6px',
                                padding: '0.35rem 0.65rem',
                                color: '#e2e8f0',
                              }}
                            >
                              <span style={{ color: '#94a3b8' }}>Recency: </span>
                              <strong>{topic.last_appeared_year || 'Not appeared'}</strong>
                            </div>

                            {(topic.cie_frequency > 0 || topic.see_frequency > 0) && (
                              <div
                                style={{
                                  backgroundColor: 'rgba(15, 23, 42, 0.5)',
                                  border: '1px solid rgba(255, 255, 255, 0.06)',
                                  borderRadius: '6px',
                                  padding: '0.35rem 0.65rem',
                                  color: '#e2e8f0',
                                }}
                              >
                                <span style={{ color: '#94a3b8' }}>CIE: </span>
                                <strong>{topic.cie_frequency}</strong>
                                <span style={{ color: '#94a3b8', marginLeft: '0.4rem' }}>SEE: </span>
                                <strong>{topic.see_frequency}</strong>
                              </div>
                            )}

                            {(topic.repeat_count || 0) > 0 && (
                              <div
                                style={{
                                  backgroundColor: 'rgba(16, 185, 129, 0.1)',
                                  border: '1px solid rgba(16, 185, 129, 0.25)',
                                  borderRadius: '6px',
                                  padding: '0.35rem 0.65rem',
                                  color: '#34d399',
                                  fontWeight: 600,
                                }}
                              >
                                <span>{topic.repeat_count} repeat links</span>
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Priority Score & Student Actions */}
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'flex-end',
                            gap: '0.85rem',
                            minWidth: '180px',
                          }}
                        >
                          {/* Priority Score Meter */}
                          <div style={{ textAlign: 'right' }}>
                            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'flex-end', gap: '0.2rem' }}>
                              <span style={{ fontSize: '1.4rem', fontWeight: 800, color: '#c084fc' }}>
                                {topic.priority_score}
                              </span>
                              <span style={{ fontSize: '0.8rem', color: '#94a3b8' }}>/100</span>
                            </div>
                            <div style={{ fontSize: '0.72rem', color: '#64748b' }}>Priority Index</div>
                          </div>

                          {/* Action Buttons */}
                          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                            {/* Topic Bookmark Toggle */}
                            {topic.topic_id && (
                              <button
                                type="button"
                                onClick={() => toggleTopicBookmark(topic)}
                                className={`content-btn ${isBookmarked ? 'is-primary' : 'is-secondary'}`}
                                style={{
                                  fontSize: '0.78rem',
                                  padding: '0.35rem 0.75rem',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '0.35rem',
                                  borderColor: isBookmarked ? '#eab308' : undefined,
                                  backgroundColor: isBookmarked ? 'rgba(234, 179, 8, 0.15)' : undefined,
                                  color: isBookmarked ? '#fde047' : undefined,
                                }}
                                title={isBookmarked ? 'Remove topic bookmark' : 'Bookmark this topic for revision'}
                              >
                                <span>{isBookmarked ? '★' : '☆'}</span>
                                <span>{isBookmarked ? 'Bookmarked' : 'Bookmark Topic'}</span>
                              </button>
                            )}

                            {/* Learning Status Select */}
                            <select
                              aria-label={`Learning status for ${topic.topic_title}`}
                              value={learningStatus}
                              disabled={savingTopic === key}
                              onChange={(e) => setTopicStatus(topic, e.target.value)}
                              style={{
                                backgroundColor: '#0f172a',
                                color: '#e2e8f0',
                                border: '1px solid rgba(255,255,255,0.15)',
                                borderRadius: '6px',
                                padding: '0.35rem 0.6rem',
                                fontSize: '0.78rem',
                                cursor: 'pointer',
                              }}
                            >
                              {LEARNING_OPTIONS.map((option) => (
                                <option key={option.value} value={option.value}>
                                  {option.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* Bookmarked Topics Section */}
          <div className="admin-content-card">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.35rem' }}>
              <span style={{ color: '#eab308', fontSize: '1.1rem' }}>★</span>
              <h2 style={{ fontSize: '1.2rem', fontWeight: 700, color: '#f8fafc' }}>
                Your Bookmarked Topics for Revision
              </h2>
            </div>
            <p style={{ color: '#94a3b8', fontSize: '0.85rem', marginBottom: '1rem' }}>
              High-yield syllabus topics saved to your personal study list.
            </p>

            {subjectBookmarkedTopics.length === 0 ? (
              <EmptyState
                title="No Topics Bookmarked"
                description="Click 'Bookmark Topic' on any high-priority topic card above to save it here for targeted revision."
              />
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '0.75rem' }}>
                {subjectBookmarkedTopics.map((bm) => (
                  <div
                    key={bm.bookmark_id}
                    style={{
                      backgroundColor: 'rgba(30, 41, 59, 0.6)',
                      border: '1px solid rgba(234, 179, 8, 0.3)',
                      borderRadius: '8px',
                      padding: '0.85rem 1rem',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '0.75rem',
                    }}
                  >
                    <div>
                      <div style={{ color: '#f8fafc', fontWeight: 600, fontSize: '0.9rem' }}>{bm.topic_title}</div>
                      <div style={{ color: '#94a3b8', fontSize: '0.78rem', marginTop: '0.2rem' }}>
                        Unit {bm.unit_number}: {bm.unit_title}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const target = analysis.topic_insights.find((t) => t.topic_id === bm.topic_id)
                        if (target) toggleTopicBookmark(target)
                        else {
                          removeTopicBookmark(session, bm.topic_id)
                            .then(() => loadTopicBookmarks())
                            .catch(() => notifications.error('Failed to remove bookmark'))
                        }
                      }}
                      className="content-btn is-secondary"
                      style={{ fontSize: '0.75rem', padding: '0.25rem 0.55rem', height: 'fit-content' }}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
