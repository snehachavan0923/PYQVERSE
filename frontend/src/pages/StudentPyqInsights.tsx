import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useStudentSubjects } from '../hooks/useStudentSubjects'
import { errorDetail } from '../services/authApi'
import {
  bookmarkTopic,
  getStudentAnalysis,
  listBookmarkedTopics,
  removeTopicBookmark,
  updateTopicProgress,
  type BookmarkedTopicItem,
  type StudentSubjectAnalysisResult,
  type SubtopicInsightItem,
  type TopicInsightItem,
} from '../services/analysisApi'
import PageHeader from '../components/PageHeader'
import StatCard from '../components/StatCard'
import EmptyState from '../components/EmptyState'
import { ErrorState, LoadingState } from '../components/PageState'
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

const PRIORITY_BADGE_MAP: Record<
  TopicInsightItem['priority_category'],
  { label: string; className: string }
> = {
  VERY_HIGH: { label: 'MUST STUDY', className: 'insights-priority-badge is-must-study' },
  HIGH: { label: 'HIGH PRIORITY', className: 'insights-priority-badge is-high' },
  MEDIUM: { label: 'MEDIUM PRIORITY', className: 'insights-priority-badge is-medium' },
  LOW: { label: 'LOW FREQUENCY', className: 'insights-priority-badge is-low' },
  INSUFFICIENT_DATA: { label: 'INSUFFICIENT DATA', className: 'insights-priority-badge is-insufficient' },
}

function getPriorityBadge(category: TopicInsightItem['priority_category'], label?: string) {
  const entry = PRIORITY_BADGE_MAP[category] ?? PRIORITY_BADGE_MAP.INSUFFICIENT_DATA
  const displayLabel = label || entry.label
  return (
    <span className={entry.className}>
      <span className="insights-priority-dot" aria-hidden="true" />
      {displayLabel}
    </span>
  )
}

function hydrateTopicProgress(data: StudentSubjectAnalysisResult): StudentSubjectAnalysisResult {
  const progressMap = new Map<string, string>()
  for (const row of data.topic_progress ?? []) {
    if (row.topic_key && row.status) {
      progressMap.set(row.topic_key, row.status)
    }
  }
  if (progressMap.size === 0) return data
  return {
    ...data,
    topic_insights: data.topic_insights.map((topic) => {
      const key = topicKey(topic)
      const savedStatus = progressMap.get(key)
      return savedStatus ? { ...topic, learning_status: savedStatus } : topic
    }),
  }
}

interface UnitGroup {
  unitKey: string
  unitNumber: number | null
  unitTitle: string
  topics: TopicInsightItem[]
  appearedCount: number
  totalMarks: number
  unitStat?: StudentSubjectAnalysisResult['unit_stats'][number]
  wrapperTopic?: TopicInsightItem
  individualTotalCount: number
  individualAppearedCount: number
}

export default function StudentPyqInsights() {
  const { session } = useAuth()
  const rawSubjects = useStudentSubjects()
  // Temporarily hide CV232TA from student AI PYQ Insights until its uploaded papers are scanned/processed; restore after verification.
  const subjects = useMemo(
    () =>
      (Array.isArray(rawSubjects) ? rawSubjects : []).filter(
        (subject) => subject.code?.trim().toUpperCase() !== 'CV232TA',
      ),
    [rawSubjects],
  )
  const [userSelectedSubjectId, setUserSelectedSubjectId] = useState<string>('')
  const [analysis, setAnalysis] = useState<StudentSubjectAnalysisResult | null>(null)
  const [bookmarkedTopics, setBookmarkedTopics] = useState<BookmarkedTopicItem[]>([])
  const [bookmarkedTopicIds, setBookmarkedTopicIds] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [savingTopic, setSavingTopic] = useState<string | null>(null)
  const [selectedUnit, setSelectedUnit] = useState<string>('ALL')
  const [selectedPriority, setSelectedPriority] = useState<string>('ALL')
  const [sortOrder, setSortOrder] = useState<'syllabus' | 'priority'>('syllabus')
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [collapsedUnits, setCollapsedUnits] = useState<Set<string>>(new Set())
  const [expandedBreakdowns, setExpandedBreakdowns] = useState<Set<string>>(new Set())
  const [reloadTick, setReloadTick] = useState(0)

  const selectedSubjectId = useMemo(() => {
    if (userSelectedSubjectId && subjects.some((s) => s.id === userSelectedSubjectId)) {
      return userSelectedSubjectId
    }
    return subjects[0]?.id || ''
  }, [userSelectedSubjectId, subjects])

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

  const triggerRefresh = () => {
    if (!selectedSubjectId) return
    setLoading(true)
    setError('')
    setReloadTick((tick) => tick + 1)
  }

  useEffect(() => {
    if (!selectedSubjectId) return
    let active = true

    Promise.resolve()
      .then(() => {
        if (!active) return
        setLoading(true)
        setError('')
        return getStudentAnalysis(session, selectedSubjectId)
      })
      .then((data) => {
        if (!active || !data) return
        const hydrated = hydrateTopicProgress(data)
        setAnalysis(hydrated)
        if (hydrated.bookmarked_topic_ids) {
          setBookmarkedTopicIds(new Set(hydrated.bookmarked_topic_ids))
        }
        loadTopicBookmarks()
      })
      .catch((err) => {
        if (!active) return
        setError(errorDetail(err, 'Unable to load PYQ topic insights for this subject'))
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [session, selectedSubjectId, reloadTick, loadTopicBookmarks])

  const handleSubjectChange = (nextSubjectId: string) => {
    setUserSelectedSubjectId(nextSubjectId)
    setSelectedUnit('ALL')
    setSelectedPriority('ALL')
    setSearchQuery('')
    setCollapsedUnits(new Set())
    setExpandedBreakdowns(new Set())
  }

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
      notifications.error(errorDetail(err, 'Failed to update bookmark'))
    }
  }

  const toggleUnitCollapse = (unitKey: string) => {
    setCollapsedUnits((prev) => {
      const next = new Set(prev)
      if (next.has(unitKey)) next.delete(unitKey)
      else next.add(unitKey)
      return next
    })
  }

  const toggleBreakdown = (key: string) => {
    setExpandedBreakdowns((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const filteredTopics = useMemo(() => {
    if (!analysis) return []
    return analysis.topic_insights.filter((topic) => {
      if (selectedUnit !== 'ALL') {
        if (selectedUnit === 'UNMAPPED' && topic.unit_number !== null) return false
        if (selectedUnit !== 'UNMAPPED' && String(topic.unit_number) !== selectedUnit) return false
      }
      const isWrapper = Boolean(topic.is_unit_wrapper && (topic.subtopics?.length ?? 0) > 0)
      if (!isWrapper && selectedPriority !== 'ALL' && topic.priority_category !== selectedPriority) {
        return false
      }
      if (isWrapper && selectedPriority !== 'ALL') {
        const subMatch = (topic.subtopics ?? []).some(
          (st) => st.priority_category === selectedPriority,
        )
        if (!subMatch) return false
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim()
        const matchTitle = topic.topic_title.toLowerCase().includes(q)
        const matchUnit = (topic.unit_title || '').toLowerCase().includes(q)
        const matchReason = (topic.why_important || '').toLowerCase().includes(q)
        const matchSub = (topic.subtopics ?? []).some((st) => st.title.toLowerCase().includes(q))
        if (!matchTitle && !matchUnit && !matchReason && !matchSub) return false
      }
      return true
    })
  }, [analysis, selectedUnit, selectedPriority, searchQuery])

  const unitGroups = useMemo<UnitGroup[]>(() => {
    if (!analysis) return []
    const unitStatMap = new Map<number, StudentSubjectAnalysisResult['unit_stats'][number]>()
    for (const u of analysis.unit_stats ?? []) {
      unitStatMap.set(u.unit_number, u)
    }

    const groups = new Map<string, UnitGroup>()
    for (const topic of filteredTopics) {
      const uNum = topic.unit_number ?? null
      const unitKey = uNum !== null ? `unit-${uNum}` : 'unit-unmapped'
      const stat = uNum !== null ? unitStatMap.get(uNum) : undefined
      const unitTitle =
        uNum !== null
          ? topic.unit_title || stat?.title || `Unit ${uNum}`
          : 'General / Provisional Topics'

      let group = groups.get(unitKey)
      if (!group) {
        group = {
          unitKey,
          unitNumber: uNum,
          unitTitle,
          topics: [],
          appearedCount: 0,
          totalMarks: 0,
          unitStat: stat,
          wrapperTopic: undefined,
          individualTotalCount: 0,
          individualAppearedCount: 0,
        }
        groups.set(unitKey, group)
      }
      group.topics.push(topic)
      if (topic.frequency > 0) group.appearedCount += 1
      group.totalMarks += topic.total_marks || 0
    }

    const sortedGroups = Array.from(groups.values()).sort((a, b) => {
      if (a.unitNumber === null && b.unitNumber === null) return 0
      if (a.unitNumber === null) return 1
      if (b.unitNumber === null) return -1
      return a.unitNumber - b.unitNumber
    })

    for (const group of sortedGroups) {
      if (
        group.topics.length === 1 &&
        group.topics[0].is_unit_wrapper &&
        (group.topics[0].subtopics?.length ?? 0) > 0
      ) {
        const wrapper = group.topics[0]
        group.wrapperTopic = wrapper
        group.individualTotalCount = wrapper.subtopics?.length ?? 0
        group.individualAppearedCount = (wrapper.subtopics ?? []).filter((s) => s.frequency > 0).length
      } else {
        group.individualTotalCount = group.topics.length
        group.individualAppearedCount = group.appearedCount
      }

      group.topics.sort((a, b) => {
        if (sortOrder === 'syllabus') {
          const orderA = a.order_index ?? 9999
          const orderB = b.order_index ?? 9999
          if (orderA !== orderB) return orderA - orderB
        }
        return b.priority_score - a.priority_score || b.frequency - a.frequency
      })
    }
    return sortedGroups
  }, [analysis, filteredTopics, sortOrder])

  const availableUnits = useMemo(() => {
    if (!analysis) return []
    const unitsMap = new Map<number, string>()
    analysis.unit_stats.forEach((u) => {
      unitsMap.set(u.unit_number, u.title)
    })
    return Array.from(unitsMap.entries()).sort((a, b) => a[0] - b[0])
  }, [analysis])

  const selectedSubject = subjects.find((s) => s.id === selectedSubjectId)
  const syllabusStatus =
    analysis?.syllabus_status || analysis?.recommendations?.syllabus_status || 'AVAILABLE'
  const isExcludedSubject =
    selectedSubject?.code === 'CS238DL' ||
    selectedSubject?.code === 'MAT149AT' ||
    syllabusStatus === 'EXCLUDED'

  const dataAvailability =
    analysis?.data_availability || (analysis && analysis.total_questions > 0 ? 'AVAILABLE' : 'NO_QUESTIONS')

  const totalOfficialTopics =
    analysis?.total_official_topics ??
    analysis?.recommendations?.total_official_topics ??
    (analysis ? analysis.topic_insights.filter((t) => !t.provisional).length : 0)

  const appearedTopicCount =
    analysis?.appeared_topic_count ??
    analysis?.recommendations?.appeared_topic_count ??
    (analysis ? analysis.topic_insights.filter((t) => t.frequency > 0 && !t.provisional).length : 0)

  const verifiedCoveredTopics =
    analysis?.verified_covered_topics ??
    analysis?.recommendations?.verified_covered_topics ??
    0

  const coverageAvailable =
    syllabusStatus === 'AVAILABLE' &&
    analysis?.coverage_score !== null &&
    analysis?.coverage_score !== undefined

  const marksAvailableAnywhere = useMemo(() => {
    if (!analysis) return false
    return (
      analysis.unit_stats.some((u) => u.marks_available || u.total_marks > 0) ||
      analysis.topic_insights.some((t) => (t.questions_with_marks ?? 0) > 0 || t.total_marks > 0)
    )
  }, [analysis])

  const subjectBookmarkedTopics = useMemo(() => {
    return bookmarkedTopics.filter((b) => b.subject_id === selectedSubjectId)
  }, [bookmarkedTopics, selectedSubjectId])

  const totalCiePapers =
    analysis?.total_cie_papers ??
    analysis?.recommendations?.total_cie_papers ??
    analysis?.papers?.filter((p) => p.exam_type === 'CIE').length ??
    0

  const totalSeePapers =
    analysis?.total_see_papers ??
    analysis?.recommendations?.total_see_papers ??
    analysis?.papers?.filter((p) => p.exam_type === 'SEE').length ??
    0

  const topLevelQuestions =
    analysis?.top_level_question_count ??
    analysis?.recommendations?.top_level_question_count ??
    null

  const subquestionCount =
    analysis?.subquestion_count ??
    analysis?.recommendations?.subquestion_count ??
    null

  const totalIndividualTopics = useMemo(() => {
    if (!analysis) return 0
    const count = analysis.topic_insights.reduce((acc, t) => {
      if (t.is_unit_wrapper && (t.subtopics?.length ?? 0) > 0) {
        return acc + (t.subtopics?.length ?? 0)
      }
      return acc + 1
    }, 0)
    return count || totalOfficialTopics
  }, [analysis, totalOfficialTopics])

  const appearedIndividualTopics = useMemo(() => {
    if (!analysis) return 0
    return analysis.topic_insights.reduce((acc, t) => {
      if (t.is_unit_wrapper && (t.subtopics?.length ?? 0) > 0) {
        return acc + (t.subtopics ?? []).filter((s) => s.frequency > 0).length
      }
      return acc + (t.frequency > 0 ? 1 : 0)
    }, 0)
  }, [analysis])

  const totalSubtopics =
    analysis?.total_subtopics ??
    analysis?.recommendations?.total_subtopics ??
    0

  const renderScoreBreakdown = (
    breakdown: TopicInsightItem['score_breakdown'] | SubtopicInsightItem['score_breakdown'],
  ) => (
    <div className="score-breakdown-panel">
      <div className="score-breakdown-grid">
        <div className="score-component">
          <div className="score-component-head">
            <span>Paper Frequency (40%)</span>
            <strong>{breakdown.frequency_score} / 40</strong>
          </div>
          <div className="score-bar-track">
            <div
              className="score-bar-fill is-freq"
              style={{ width: `${Math.min((breakdown.frequency_score / 40) * 100, 100)}%` }}
            />
          </div>
        </div>

        <div className="score-component">
          <div className="score-component-head">
            <span>Marks Yield (30%)</span>
            <strong>{breakdown.marks_score} / 30</strong>
          </div>
          <div className="score-bar-track">
            <div
              className="score-bar-fill is-marks"
              style={{ width: `${Math.min((breakdown.marks_score / 30) * 100, 100)}%` }}
            />
          </div>
        </div>

        <div className="score-component">
          <div className="score-component-head">
            <span>Recency (20%)</span>
            <strong>{breakdown.recency_score} / 20</strong>
          </div>
          <div className="score-bar-track">
            <div
              className="score-bar-fill is-recency"
              style={{ width: `${Math.min((breakdown.recency_score / 20) * 100, 100)}%` }}
            />
          </div>
        </div>

        <div className="score-component">
          <div className="score-component-head">
            <span>Repeat Evidence (10%)</span>
            <strong>{breakdown.repeat_bonus} / 10</strong>
          </div>
          <div className="score-bar-track">
            <div
              className="score-bar-fill is-repeat"
              style={{ width: `${Math.min((breakdown.repeat_bonus / 10) * 100, 100)}%` }}
            />
          </div>
        </div>
      </div>
      <p className="score-breakdown-note">
        Calculated deterministically from historical papers. Reflects past examination importance, not a prediction of future questions.
      </p>
    </div>
  )

  const renderEvidenceChips = (item: {
    frequency: number
    distinct_papers_count?: number
    papers_appeared?: number
    cie_frequency: number
    see_frequency: number
    cie_papers_appeared?: number
    see_papers_appeared?: number
    top_level_question_count?: number
    subquestion_count?: number
    questions_with_marks?: number
    total_marks: number
    avg_marks?: number
    last_appeared_year: number | null
    repeat_count?: number
  }) => {
    const ciePapers = item.cie_papers_appeared ?? 0
    const seePapers = item.see_papers_appeared ?? 0
    const hasMarks = (item.questions_with_marks ?? 0) > 0 || item.total_marks > 0
    const topLvl = item.top_level_question_count ?? 0
    const subq = item.subquestion_count ?? 0

    return (
      <div className="topic-metrics-row">
        <span className="topic-metric-chip">
          CIE Question Appearances: <strong>{item.cie_frequency}</strong>
          {totalCiePapers > 0 && ` (${ciePapers} of ${totalCiePapers} CIE paper${totalCiePapers === 1 ? '' : 's'})`}
        </span>
        <span className="topic-metric-chip">
          SEE Question Appearances: <strong>{item.see_frequency}</strong>
          {totalSeePapers > 0
            ? ` (${seePapers} of ${totalSeePapers} SEE paper${totalSeePapers === 1 ? '' : 's'})`
            : ' (0 SEE papers)'}
        </span>
        <span className="topic-metric-chip">
          Total Appearances: <strong>{item.frequency}</strong>
          {item.frequency > 0 && (topLvl > 0 || subq > 0)
            ? ` (${topLvl} top-level · ${subq} subquestion${subq === 1 ? '' : 's'})`
            : ''}
        </span>
        <span className="topic-metric-chip">
          Historical Marks:{' '}
          <strong>
            {item.frequency === 0 ? '0M' : hasMarks ? `${item.total_marks}M` : 'N/A'}
          </strong>
          {hasMarks && item.avg_marks ? ` (avg ${item.avg_marks}M/Q)` : ''}
        </span>
        <span className="topic-metric-chip">
          Most Recent Year: <strong>{item.last_appeared_year || 'Not appeared'}</strong>
        </span>
        {(item.repeat_count || 0) > 0 && (
          <span className="topic-metric-chip is-repeat">
            Repeat Evidence: <strong>{item.repeat_count}</strong> link
            {item.repeat_count === 1 ? '' : 's'}
          </span>
        )}
      </div>
    )
  }

  const allUnitsCollapsed =
    unitGroups.length > 0 && unitGroups.every((g) => collapsedUnits.has(g.unitKey))

  const toggleAllUnits = () => {
    if (allUnitsCollapsed) {
      setCollapsedUnits(new Set())
    } else {
      setCollapsedUnits(new Set(unitGroups.map((g) => g.unitKey)))
    }
  }

  return (
    <section className="dashboard-page">
      <PageHeader
        eyebrow="Study What's Actually Asked"
        title="Important Topics & Syllabus Analysis"
        description="Official syllabus topics grouped by unit and ranked by historical examination frequency, marks yield, recency, and repeat evidence."
      />

      {/* Subject Selector & Refresh Toolbar */}
      <div className="filter-bar insights-toolbar">
        <label htmlFor="subject-select">
          Select Subject
          <select
            id="subject-select"
            value={selectedSubjectId}
            onChange={(e) => handleSubjectChange(e.target.value)}
          >
            {subjects.length === 0 && <option value="">No enrolled subjects</option>}
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.code} — {s.name}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          onClick={triggerRefresh}
          disabled={loading || !selectedSubjectId}
          className="secondary-button compact-button"
        >
          {loading ? 'Refreshing…' : '↻ Refresh Analysis'}
        </button>
      </div>

      {loading && <LoadingState label="Loading historical topic priority scores and exam weightage..." />}

      {error && !loading && <ErrorState message={error} onRetry={triggerRefresh} />}

      {!loading && !error && !selectedSubjectId && (
        <EmptyState
          title="No enrolled subjects found"
          description="Complete your semester onboarding or contact faculty to enroll in subjects and view PYQ insights."
        />
      )}

      {!loading && !error && analysis && (
        <div className="insights-stack">
          {/* Excluded Subject Notice */}
          {isExcludedSubject && (
            <div className="insights-notice is-info" role="status">
              <strong>Theory Examination Exemption</strong>
              <p>
                {selectedSubject?.code === 'CS238DL'
                  ? 'CS238DL (Applied Design Thinking Lab) is a hands-on practical studio and lab course. Written theory question papers are not applicable.'
                  : 'MAT149AT is an audit bridge course in mathematics excluded from standard theory PYQ analysis.'}
              </p>
            </div>
          )}

          {/* Neutral Informational Note when papers await extraction or none uploaded */}
          {!isExcludedSubject && dataAvailability === 'NO_QUESTIONS' && (
            <div className="insights-note" role="status">
              <svg
                className="insights-note-icon"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="M12 16v-4" />
                <path d="M12 8h.01" />
              </svg>
              <p>
                {analysis.total_papers > 0 ? (
                  <>
                    <strong>Note:</strong> {analysis.total_papers} uploaded question paper(s) are awaiting text extraction. These PDFs may contain scanned pages requiring OCR or manual processing. Official syllabus topics are displayed below; historical statistics will become available after successful processing.
                  </>
                ) : (
                  <>
                    <strong>No examination papers indexed yet:</strong> Official syllabus units and topics are displayed below. Historical statistics will appear once question papers are uploaded and processed.
                  </>
                )}
              </p>
            </div>
          )}

          {/* Preliminary Historical Data Notice */}
          {!isExcludedSubject && analysis.total_papers > 0 && analysis.recommendations?.insufficient_data && (
            <div className="insights-notice is-warning" role="status">
              <strong>Preliminary Historical Signal:</strong> Only {analysis.total_papers} paper(s) indexed for this subject. Topics are marked Insufficient Data until at least 2 exam papers are analysed.
            </div>
          )}

          {/* 5 High-Level Overview Cards */}
          {!isExcludedSubject && (
            <div className="stat-grid insights-overview-grid">
              <StatCard
                label="Analysed Papers"
                value={analysis.total_papers}
                hint={
                  analysis.total_papers > 0
                    ? `${totalCiePapers} CIE · ${totalSeePapers} SEE uploaded`
                    : 'Awaiting PYQ uploads'
                }
              />
              <StatCard
                label="Questions Analysed"
                value={analysis.total_questions}
                hint={
                  analysis.total_questions > 0 && topLevelQuestions !== null && subquestionCount !== null
                    ? `${topLevelQuestions} top-level · ${subquestionCount} subquestions`
                    : analysis.total_questions > 0
                      ? 'Extracted from uploaded papers'
                      : 'No extracted questions yet'
                }
              />
              <StatCard
                label="Syllabus Topics Tracked"
                value={
                  totalIndividualTopics > 0
                    ? `${appearedIndividualTopics} / ${totalIndividualTopics}`
                    : analysis.topics_discovered ?? analysis.topic_insights.length
                }
                hint={
                  totalOfficialTopics > 0
                    ? totalSubtopics > 0 && totalIndividualTopics === totalOfficialTopics
                      ? `${appearedTopicCount} of ${totalOfficialTopics} topics (${totalSubtopics} subtopics)`
                      : `${appearedIndividualTopics} appeared of ${totalIndividualTopics} official topics`
                    : 'Provisional topic clusters'
                }
              />
              <StatCard
                label="Repeated Question Evidence"
                value={analysis.repeated_question_count ?? 0}
                hint="Cross-paper match pairs"
              />
              <StatCard
                label="Syllabus Exam Coverage"
                value={coverageAvailable ? `${analysis.coverage_score}%` : 'Pending'}
                hint={
                  coverageAvailable
                    ? `${verifiedCoveredTopics} of ${totalOfficialTopics} verified in papers`
                    : 'Official syllabus not imported'
                }
              />
            </div>
          )}

          {/* Unit-wise Weightage & Marks Distribution */}
          {!isExcludedSubject && analysis.unit_stats && analysis.unit_stats.length > 0 && (
            <section className="dashboard-card insights-section-card">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">Official Blueprint vs Historical Evidence</p>
                  <h2>Unit-wise Weightage & Marks Distribution</h2>
                </div>
                {!marksAvailableAnywhere && analysis.total_questions > 0 && (
                  <span className="tag">Marks unavailable in source PDFs</span>
                )}
              </div>
              <p className="muted insights-section-desc">
                Official SEE unit allocations reflect the syllabus examination scheme
                {analysis.exam_scheme?.part_a_marks
                  ? ` (Part B unit allocation plus ${analysis.exam_scheme.part_a_marks}M Part A objective across all units)`
                  : ''}
                . Historical unit figures reflect actual extracted PYQ marks (counted once per question under its primary unit) and do not assume equal topic weightage.
              </p>

              <div className="unit-weightage-grid">
                {[...analysis.unit_stats]
                  .sort((a, b) => a.unit_number - b.unit_number)
                  .map((u) => {
                    const hasMarks =
                      u.marks_available !== false &&
                      (u.total_marks > 0 || (u.questions_with_marks ?? 0) > 0)
                    return (
                      <article className="unit-weightage-card" key={u.unit_number}>
                        <div className="unit-weightage-head">
                          <span className="unit-weightage-title">
                            Unit {u.unit_number}: {u.title}
                          </span>
                          <span className="unit-weightage-pct">
                            {hasMarks
                              ? `${u.marks_percentage}%`
                              : u.question_count > 0
                                ? 'Marks N/A'
                                : '0%'}
                          </span>
                        </div>

                        <div className="unit-scheme-row">
                          <span className="unit-scheme-label">Official SEE Scheme:</span>
                          <strong>
                            {u.official_see_marks != null
                              ? `${u.official_see_marks} marks (Part B)`
                              : 'Verify syllabus PDF'}
                          </strong>
                        </div>

                        <div className="unit-progress-track" aria-hidden="true">
                          <div
                            className="unit-progress-fill"
                            style={{
                              width: `${hasMarks ? Math.min(u.marks_percentage, 100) : 0}%`,
                            }}
                          />
                        </div>

                        <div className="unit-weightage-meta">
                          <span>
                            Historical:{' '}
                            <strong>
                              {hasMarks
                                ? `${u.total_marks} marks`
                                : u.question_count > 0
                                  ? 'Marks N/A'
                                  : '0 marks'}
                            </strong>
                          </span>
                          <span>
                            {u.question_count} mapped Q{u.question_count === 1 ? '' : 's'}
                            {u.question_count > 0 &&
                            (u.top_level_question_count !== undefined ||
                              u.subquestion_count !== undefined)
                              ? ` (${u.top_level_question_count ?? 0} top · ${u.subquestion_count ?? 0} sub)`
                              : ''}
                          </span>
                        </div>

                        {(totalCiePapers > 0 || totalSeePapers > 0) && (
                          <div className="unit-weightage-exam-split">
                            <span>
                              CIE: {u.cie_question_count ?? 0} Qs ({u.cie_papers_appeared ?? 0}/
                              {totalCiePapers}p)
                            </span>
                            <span>
                              SEE: {u.see_question_count ?? 0} Qs ({u.see_papers_appeared ?? 0}/
                              {totalSeePapers}p)
                            </span>
                          </div>
                        )}
                      </article>
                    )
                  })}
              </div>
            </section>
          )}

          {/* Top Priority Topics to Study First */}
          {!isExcludedSubject &&
            !analysis.recommendations?.insufficient_data &&
            analysis.recommendations?.study_first &&
            analysis.recommendations.study_first.length > 0 && (
              <section className="dashboard-card insights-study-first-card">
                <div className="section-heading">
                  <div>
                    <p className="eyebrow">Highest Historical Evidence</p>
                    <h2>Top Priority Topics to Study First</h2>
                  </div>
                </div>
                <p className="muted insights-section-desc">
                  Ranked strictly by recurring distinct-paper frequency, marks yield, recency, and repeat links. Not a future exam prediction.
                </p>
                <div className="study-first-grid">
                  {analysis.recommendations.study_first.map((item, idx) => (
                    <div className="study-first-item" key={item.topic_id ?? `${item.topic_title}-${idx}`}>
                      <div className="study-first-info">
                        <strong>{item.topic_title}</strong>
                        <span>
                          {item.unit_number ? `Unit ${item.unit_number}` : ''}
                          {item.unit_title ? ` — ${item.unit_title}` : ''}
                        </span>
                      </div>
                      <div className="study-first-score">
                        <strong>{item.priority_score}</strong>
                        <span>/100</span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

          {/* Syllabus-Oriented Unit-Grouped Important Topics */}
          {!isExcludedSubject && (
            <section className="dashboard-card insights-section-card">
              <div className="insights-topics-header">
                <div>
                  <p className="eyebrow">Syllabus Breakdown</p>
                  <h2>Important Syllabus Topics by Unit</h2>
                  <p className="muted insights-section-desc">
                    Weighted priority score: 40% Paper Frequency, 30% Marks Yield, 20% Recency, 10% Repeat Evidence.
                  </p>
                </div>

                <div className="insights-controls">
                  <input
                    type="search"
                    aria-label="Filter topics"
                    placeholder="Search topic or unit…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="insights-control-input"
                  />
                  <select
                    aria-label="Filter by Priority"
                    value={selectedPriority}
                    onChange={(e) => setSelectedPriority(e.target.value)}
                    className="insights-control-select"
                  >
                    <option value="ALL">All Priorities</option>
                    <option value="VERY_HIGH">Must Study</option>
                    <option value="HIGH">High Priority</option>
                    <option value="MEDIUM">Medium Priority</option>
                    <option value="LOW">Low Frequency</option>
                    <option value="INSUFFICIENT_DATA">Insufficient Data</option>
                  </select>
                  <select
                    aria-label="Filter by Unit"
                    value={selectedUnit}
                    onChange={(e) => setSelectedUnit(e.target.value)}
                    className="insights-control-select"
                  >
                    <option value="ALL">All Units</option>
                    {availableUnits.map(([num, title]) => (
                      <option key={num} value={String(num)}>
                        Unit {num}: {title.slice(0, 32)}
                      </option>
                    ))}
                    <option value="UNMAPPED">Provisional / Unassigned</option>
                  </select>
                  <select
                    aria-label="Sort topics"
                    value={sortOrder}
                    onChange={(e) => setSortOrder(e.target.value as 'syllabus' | 'priority')}
                    className="insights-control-select"
                  >
                    <option value="syllabus">Sort: Official Syllabus Order</option>
                    <option value="priority">Sort: Priority Score</option>
                  </select>
                  {unitGroups.length > 1 && (
                    <button
                      type="button"
                      onClick={toggleAllUnits}
                      className="secondary-button compact-button"
                    >
                      {allUnitsCollapsed ? 'Expand all units' : 'Collapse all units'}
                    </button>
                  )}
                </div>
              </div>

              {unitGroups.length === 0 ? (
                <EmptyState
                  title="No Matching Topics"
                  description={
                    searchQuery || selectedUnit !== 'ALL' || selectedPriority !== 'ALL'
                      ? 'Try clearing or adjusting your unit, priority, or search filters.'
                      : 'No official syllabus topics are available for this subject yet.'
                  }
                />
              ) : (
                <div className="unit-groups-stack">
                  {unitGroups.map((group) => {
                    const isCollapsed = collapsedUnits.has(group.unitKey)
                    const unitStat = group.unitStat
                    const wrapper = group.wrapperTopic
                    const wrapperSubtopics = wrapper?.subtopics
                      ? [...wrapper.subtopics]
                          .filter((st) => {
                            if (selectedPriority !== 'ALL' && st.priority_category !== selectedPriority) {
                              return false
                            }
                            if (searchQuery.trim()) {
                              const q = searchQuery.toLowerCase().trim()
                              const matchSub = st.title.toLowerCase().includes(q)
                              const matchUnit = (group.unitTitle || '').toLowerCase().includes(q)
                              return matchSub || matchUnit
                            }
                            return true
                          })
                          .sort((a, b) =>
                            sortOrder === 'priority'
                              ? b.priority_score - a.priority_score || b.frequency - a.frequency
                              : a.order_index - b.order_index,
                          )
                      : []

                    return (
                      <div className="unit-group-section" key={group.unitKey}>
                        <button
                          type="button"
                          className="unit-group-header"
                          aria-expanded={!isCollapsed}
                          onClick={() => toggleUnitCollapse(group.unitKey)}
                        >
                          <div className="unit-group-title-wrap">
                            <span className="unit-group-chevron" aria-hidden="true">
                              {isCollapsed ? '▸' : '▾'}
                            </span>
                            <div className="unit-group-headings">
                              <span className="unit-group-label">
                                {group.unitNumber !== null ? `UNIT ${group.unitNumber}` : 'PROVISIONAL'}
                              </span>
                              <h3>
                                {group.unitNumber !== null
                                  ? `Unit ${group.unitNumber} — ${group.unitTitle}`
                                  : group.unitTitle}
                              </h3>
                            </div>
                          </div>
                          <div className="unit-group-summary">
                            {unitStat?.official_see_marks != null && (
                              <span className="tag is-scheme">
                                Official SEE: {unitStat.official_see_marks}M
                              </span>
                            )}
                            <span className="tag">
                              {group.individualAppearedCount}/{group.individualTotalCount} appeared
                            </span>
                            {unitStat ? (
                              <span className="tag">
                                {unitStat.question_count} mapped Q{unitStat.question_count === 1 ? '' : 's'}
                              </span>
                            ) : null}
                            {(unitStat ? unitStat.total_marks : group.totalMarks) > 0 && (
                              <span className="tag">
                                {unitStat ? unitStat.total_marks : group.totalMarks} historical M
                              </span>
                            )}
                          </div>
                        </button>

                        {!isCollapsed && wrapper && (
                          <div className="unit-topics-list">
                            {/* Unit Topic Controls & Aggregate Summary for single-wrapper syllabus units */}
                            <div className="unit-wrapper-controls">
                              <div className="unit-wrapper-meta">
                                <span>
                                  <strong>Unit Historical Total:</strong> {wrapper.frequency} mapped Q
                                  {wrapper.frequency === 1 ? '' : 's'} · CIE:{' '}
                                  {wrapper.cie_frequency} ({wrapper.cie_papers_appeared ?? 0}/
                                  {totalCiePapers}p) · SEE: {wrapper.see_frequency} (
                                  {wrapper.see_papers_appeared ?? 0}/{totalSeePapers}p)
                                </span>
                                {(wrapper.unattributed_subtopic_questions ?? 0) > 0 && (
                                  <span className="muted">
                                    ({wrapper.unattributed_subtopic_questions} general unit question
                                    {wrapper.unattributed_subtopic_questions === 1 ? '' : 's'} did
                                    not name a specific subtopic)
                                  </span>
                                )}
                              </div>
                              <div className="unit-wrapper-actions">
                                {wrapper.topic_id && (
                                  <button
                                    type="button"
                                    onClick={() => toggleTopicBookmark(wrapper)}
                                    className={`secondary-button compact-button topic-bookmark-btn${bookmarkedTopicIds.has(wrapper.topic_id) ? ' is-active' : ''}`}
                                  >
                                    <span>{bookmarkedTopicIds.has(wrapper.topic_id) ? '★' : '☆'}</span>
                                    <span>
                                      {bookmarkedTopicIds.has(wrapper.topic_id)
                                        ? 'Bookmarked'
                                        : 'Bookmark Topic'}
                                    </span>
                                  </button>
                                )}
                                <select
                                  aria-label={`Learning status for ${wrapper.topic_title}`}
                                  value={wrapper.learning_status || 'NOT_STARTED'}
                                  disabled={savingTopic === topicKey(wrapper)}
                                  onChange={(e) => setTopicStatus(wrapper, e.target.value)}
                                  className="topic-learning-select"
                                >
                                  {LEARNING_OPTIONS.map((option) => (
                                    <option key={option.value} value={option.value}>
                                      {option.label}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>

                            {wrapperSubtopics.map((sub) => {
                              const subKey = `sub-${sub.subtopic_id}`
                              const isBreakdownOpen = expandedBreakdowns.has(subKey)
                              return (
                                <article
                                  key={sub.subtopic_id}
                                  className={`topic-insight-card${sub.frequency === 0 ? ' is-unappeared' : ''}`}
                                >
                                  <div className="topic-insight-top">
                                    <div className="topic-insight-main">
                                      <div className="topic-insight-title-row">
                                        <h4>{sub.title}</h4>
                                        {getPriorityBadge(sub.priority_category, sub.priority_label)}
                                      </div>
                                      <div className="topic-insight-unit-sub">
                                        Unit {group.unitNumber} — {group.unitTitle}
                                      </div>
                                      {sub.why_important && (
                                        <div className="topic-evidence-box">
                                          <strong>Historical Evidence: </strong>
                                          {sub.why_important}
                                        </div>
                                      )}
                                      {renderEvidenceChips(sub)}
                                    </div>

                                    <div className="topic-insight-side">
                                      <div className="topic-score-display">
                                        <div className="topic-score-value">
                                          <strong>{sub.priority_score}</strong>
                                          <span>/100</span>
                                        </div>
                                        <span className="topic-score-caption">
                                          Historical Priority Index
                                        </span>
                                      </div>

                                      {sub.score_breakdown && (
                                        <button
                                          type="button"
                                          aria-expanded={isBreakdownOpen}
                                          onClick={() => toggleBreakdown(subKey)}
                                          className="text-button topic-breakdown-toggle"
                                        >
                                          {isBreakdownOpen
                                            ? 'Hide score breakdown ▴'
                                            : 'View score breakdown ▾'}
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                  {isBreakdownOpen &&
                                    sub.score_breakdown &&
                                    renderScoreBreakdown(sub.score_breakdown)}
                                </article>
                              )
                            })}
                          </div>
                        )}

                        {!isCollapsed && !wrapper && (
                          <div className="unit-topics-list">
                            {group.topics.map((topic) => {
                              const key = topicKey(topic)
                              const learningStatus = topic.learning_status || 'NOT_STARTED'
                              const isBookmarked = topic.topic_id
                                ? bookmarkedTopicIds.has(topic.topic_id)
                                : false
                              const isBreakdownOpen = expandedBreakdowns.has(key)

                              return (
                                <article
                                  key={key}
                                  className={`topic-insight-card${isBookmarked ? ' is-bookmarked' : ''}${topic.frequency === 0 ? ' is-unappeared' : ''}`}
                                >
                                  <div className="topic-insight-top">
                                    <div className="topic-insight-main">
                                      <div className="topic-insight-title-row">
                                        <h4>{topic.topic_title}</h4>
                                        {getPriorityBadge(topic.priority_category, topic.priority_label)}
                                        {topic.topic_kind === 'SELF_LEARNING' && (
                                          <span className="tag is-extended">Extended / Self-Learning</span>
                                        )}
                                        {topic.provisional && (
                                          <span className="tag">Provisional</span>
                                        )}
                                      </div>
                                      <div className="topic-insight-unit-sub">
                                        {topic.unit_number !== null
                                          ? `Unit ${topic.unit_number}${topic.unit_title ? ` — ${topic.unit_title}` : ''}`
                                          : 'Provisional Topic'}
                                      </div>

                                      {topic.why_important && (
                                        <div className="topic-evidence-box">
                                          <strong>Historical Evidence: </strong>
                                          {topic.why_important}
                                        </div>
                                      )}

                                      {renderEvidenceChips(topic)}

                                      {(topic.subtopics?.length ?? 0) > 0 && (
                                        <div className="topic-subtopics-box">
                                          <span className="topic-subtopics-heading">
                                            Official Syllabus Topics ({topic.subtopics?.length}):
                                          </span>
                                          <div className="topic-subtopics-grid">
                                            {(topic.subtopics ?? []).map((st) => (
                                              <div
                                                key={st.subtopic_id}
                                                className={`topic-subtopic-item${st.frequency === 0 ? ' is-zero' : ''}`}
                                              >
                                                <span className="topic-subtopic-title">{st.title}</span>
                                                <span className="topic-subtopic-stats">
                                                  {st.frequency > 0
                                                    ? `CIE ${st.cie_frequency} (${st.cie_papers_appeared ?? 0}p) · SEE ${st.see_frequency} (${st.see_papers_appeared ?? 0}p)${st.total_marks > 0 ? ` · ${st.total_marks}M` : ''}`
                                                    : '0 Qs in analysed papers'}
                                                </span>
                                              </div>
                                            ))}
                                          </div>
                                        </div>
                                      )}
                                    </div>

                                    <div className="topic-insight-side">
                                      <div className="topic-score-display">
                                        <div className="topic-score-value">
                                          <strong>{topic.priority_score}</strong>
                                          <span>/100</span>
                                        </div>
                                        <span className="topic-score-caption">
                                          Historical Priority Index
                                        </span>
                                      </div>

                                      <div className="topic-card-actions">
                                        {topic.topic_id && (
                                          <button
                                            type="button"
                                            onClick={() => toggleTopicBookmark(topic)}
                                            className={`secondary-button compact-button topic-bookmark-btn${isBookmarked ? ' is-active' : ''}`}
                                            title={
                                              isBookmarked
                                                ? 'Remove topic bookmark'
                                                : 'Bookmark this topic for revision'
                                            }
                                          >
                                            <span>{isBookmarked ? '★' : '☆'}</span>
                                            <span>{isBookmarked ? 'Bookmarked' : 'Bookmark Topic'}</span>
                                          </button>
                                        )}

                                        <select
                                          aria-label={`Learning status for ${topic.topic_title}`}
                                          value={learningStatus}
                                          disabled={savingTopic === key}
                                          onChange={(e) => setTopicStatus(topic, e.target.value)}
                                          className="topic-learning-select"
                                        >
                                          {LEARNING_OPTIONS.map((option) => (
                                            <option key={option.value} value={option.value}>
                                              {option.label}
                                            </option>
                                          ))}
                                        </select>
                                      </div>

                                      {topic.score_breakdown && (
                                        <button
                                          type="button"
                                          aria-expanded={isBreakdownOpen}
                                          onClick={() => toggleBreakdown(key)}
                                          className="text-button topic-breakdown-toggle"
                                        >
                                          {isBreakdownOpen
                                            ? 'Hide score breakdown ▴'
                                            : 'View score breakdown ▾'}
                                        </button>
                                      )}
                                    </div>
                                  </div>

                                  {isBreakdownOpen &&
                                    topic.score_breakdown &&
                                    renderScoreBreakdown(topic.score_breakdown)}
                                </article>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          )}

          {/* Bookmarked Topics Section */}
          {!isExcludedSubject && (
            <section className="dashboard-card insights-section-card">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">Revision List</p>
                  <h2>Your Bookmarked Topics for Revision</h2>
                </div>
                {subjectBookmarkedTopics.length > 0 && (
                  <span className="tag">{subjectBookmarkedTopics.length} saved</span>
                )}
              </div>
              <p className="muted insights-section-desc">
                High-yield syllabus topics saved to your personal revision checklist for this subject.
              </p>

              {subjectBookmarkedTopics.length === 0 ? (
                <EmptyState
                  title="No Topics Bookmarked"
                  description="Click 'Bookmark Topic' on any syllabus topic card above to save it here for targeted revision."
                />
              ) : (
                <div className="bookmarked-topics-grid">
                  {subjectBookmarkedTopics.map((bm) => (
                    <article className="bookmarked-topic-card" key={bm.bookmark_id}>
                      <div className="bookmarked-topic-info">
                        <strong>{bm.topic_title}</strong>
                        <span>
                          Unit {bm.unit_number}: {bm.unit_title}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const target = analysis.topic_insights.find(
                            (t) => t.topic_id === bm.topic_id,
                          )
                          if (target) {
                            void toggleTopicBookmark(target)
                          } else {
                            removeTopicBookmark(session, bm.topic_id)
                              .then(() => {
                                setBookmarkedTopics((prev) =>
                                  prev.filter((item) => item.topic_id !== bm.topic_id),
                                )
                                setBookmarkedTopicIds((prev) => {
                                  const next = new Set(prev)
                                  next.delete(bm.topic_id)
                                  return next
                                })
                                notifications.success(`Removed "${bm.topic_title}" from bookmarks`)
                              })
                              .catch(() => notifications.error('Failed to remove bookmark'))
                          }
                        }}
                        className="secondary-button compact-button"
                      >
                        Remove
                      </button>
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </section>
  )
}
