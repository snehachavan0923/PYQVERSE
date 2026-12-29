import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  session: { access_token: 'fake-token' },
  getStudentAnalysis: vi.fn(),
  listBookmarkedTopics: vi.fn(),
  bookmarkTopic: vi.fn(),
  removeTopicBookmark: vi.fn(),
  updateTopicProgress: vi.fn(),
  subjects: [
    { id: 'sub-1', code: 'CS235AT', name: 'Operating Systems' },
    { id: 'sub-2', code: 'CS238DL', name: 'Applied Design Thinking Lab' },
  ],
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ session: mocks.session }),
}))

vi.mock('../hooks/useStudentSubjects', () => ({
  useStudentSubjects: () => mocks.subjects,
}))

vi.mock('../services/analysisApi', () => ({
  getStudentAnalysis: mocks.getStudentAnalysis,
  listBookmarkedTopics: mocks.listBookmarkedTopics,
  bookmarkTopic: mocks.bookmarkTopic,
  removeTopicBookmark: mocks.removeTopicBookmark,
  updateTopicProgress: mocks.updateTopicProgress,
}))

vi.mock('../services/notification', () => ({
  default: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

import StudentPyqInsights from '../pages/StudentPyqInsights'

const fullAnalysisPayload = {
  subject_id: 'sub-1',
  subject_code: 'CS235AT',
  subject_name: 'Operating Systems',
  total_papers: 4,
  total_cie_papers: 3,
  total_see_papers: 1,
  total_questions: 42,
  top_level_question_count: 10,
  subquestion_count: 32,
  coverage_score: 66.7,
  syllabus_status: 'AVAILABLE' as const,
  data_availability: 'AVAILABLE' as const,
  topics_discovered: 3,
  total_official_topics: 3,
  appeared_topic_count: 2,
  verified_covered_topics: 2,
  repeated_question_count: 3,
  exam_scheme: { rubric_found: true, part_a_marks: 10, total_marks: 100 },
  unit_stats: [
    {
      unit_id: 'u-1',
      unit_number: 1,
      title: 'Process Management',
      question_count: 20,
      top_level_question_count: 5,
      subquestion_count: 15,
      cie_question_count: 8,
      see_question_count: 12,
      cie_papers_appeared: 2,
      see_papers_appeared: 1,
      questions_with_marks: 20,
      total_marks: 100,
      marks_available: true,
      marks_percentage: 66.7,
      official_see_marks: 18,
    },
    {
      unit_id: 'u-2',
      unit_number: 2,
      title: 'Memory Management',
      question_count: 10,
      top_level_question_count: 3,
      subquestion_count: 7,
      cie_question_count: 4,
      see_question_count: 6,
      cie_papers_appeared: 1,
      see_papers_appeared: 1,
      questions_with_marks: 0,
      total_marks: 0,
      marks_available: false,
      marks_percentage: 0.0,
      official_see_marks: 18,
    },
  ],
  topic_insights: [
    {
      topic_id: 't-2',
      topic_key: 'threads',
      topic_title: 'Threads',
      topic_kind: 'SELF_LEARNING',
      order_index: 1,
      is_unit_wrapper: false,
      unit_id: 'u-1',
      unit_number: 1,
      unit_title: 'Process Management',
      frequency: 2,
      top_level_question_count: 1,
      subquestion_count: 1,
      distinct_papers_count: 1,
      papers_appeared: 1,
      cie_papers_appeared: 1,
      see_papers_appeared: 0,
      questions_with_marks: 2,
      total_marks: 12,
      avg_marks: 6.0,
      last_appeared_year: 2024,
      years_appeared: [2024],
      cie_frequency: 2,
      see_frequency: 0,
      repeat_count: 0,
      priority_score: 25.0,
      priority_category: 'LOW' as const,
      priority_label: 'LOW FREQUENCY',
      why_important: 'Appeared in 1 of 4 papers.',
      score_breakdown: {
        frequency_score: 10.0,
        marks_score: 5.0,
        recency_score: 10.0,
        repeat_bonus: 0.0,
      },
      subtopics: [],
    },
    {
      topic_id: 't-1',
      topic_key: 'process-concept',
      topic_title: 'Process Concept',
      topic_kind: 'SYLLABUS',
      order_index: 2,
      is_unit_wrapper: false,
      unit_id: 'u-1',
      unit_number: 1,
      unit_title: 'Process Management',
      frequency: 8,
      top_level_question_count: 2,
      subquestion_count: 6,
      distinct_papers_count: 4,
      papers_appeared: 4,
      cie_papers_appeared: 3,
      see_papers_appeared: 1,
      questions_with_marks: 8,
      total_marks: 48,
      avg_marks: 6.0,
      last_appeared_year: 2025,
      years_appeared: [2025, 2024],
      cie_frequency: 4,
      see_frequency: 4,
      repeat_count: 2,
      priority_score: 90.0,
      priority_category: 'VERY_HIGH' as const,
      priority_label: 'MUST STUDY',
      why_important: 'Appeared in 4 of 4 analysed paper(s).',
      score_breakdown: {
        frequency_score: 40.0,
        marks_score: 20.0,
        recency_score: 20.0,
        repeat_bonus: 10.0,
      },
      subtopics: [],
    },
    {
      topic_id: 't-3',
      topic_key: 'paging',
      topic_title: 'Paging',
      topic_kind: 'SYLLABUS',
      order_index: 1,
      is_unit_wrapper: true,
      unit_id: 'u-2',
      unit_number: 2,
      unit_title: 'Memory Management',
      frequency: 2,
      top_level_question_count: 0,
      subquestion_count: 2,
      distinct_papers_count: 1,
      papers_appeared: 1,
      cie_papers_appeared: 0,
      see_papers_appeared: 1,
      questions_with_marks: 0,
      total_marks: 0,
      avg_marks: 0.0,
      last_appeared_year: 2024,
      years_appeared: [2024],
      cie_frequency: 0,
      see_frequency: 2,
      repeat_count: 0,
      priority_score: 30.0,
      priority_category: 'LOW' as const,
      priority_label: 'LOW FREQUENCY',
      why_important: 'Appeared in 1 SEE paper.',
      score_breakdown: {
        frequency_score: 10.0,
        marks_score: 0.0,
        recency_score: 20.0,
        repeat_bonus: 0.0,
      },
      subtopics: [
        {
          subtopic_id: 'st-1',
          topic_id: 't-3',
          topic_key: 'paging-demand',
          title: 'Demand Paging',
          order_index: 1,
          unit_number: 2,
          unit_title: 'Memory Management',
          frequency: 2,
          top_level_question_count: 0,
          subquestion_count: 2,
          distinct_papers_count: 1,
          papers_appeared: 1,
          cie_frequency: 0,
          see_frequency: 2,
          cie_papers_appeared: 0,
          see_papers_appeared: 1,
          questions_with_marks: 0,
          total_marks: 0,
          avg_marks: 0.0,
          last_appeared_year: 2024,
          years_appeared: [2024],
          repeat_count: 0,
          priority_score: 30.0,
          priority_category: 'LOW' as const,
          priority_label: 'LOW FREQUENCY',
          score_breakdown: {
            frequency_score: 10.0,
            marks_score: 0.0,
            recency_score: 20.0,
            repeat_bonus: 0.0,
          },
          why_important: 'Matched 2 question appearances.',
        },
        {
          subtopic_id: 'st-2',
          topic_id: 't-3',
          topic_key: 'paging-thrashing',
          title: 'Thrashing',
          order_index: 2,
          unit_number: 2,
          unit_title: 'Memory Management',
          frequency: 0,
          top_level_question_count: 0,
          subquestion_count: 0,
          distinct_papers_count: 0,
          papers_appeared: 0,
          cie_frequency: 0,
          see_frequency: 0,
          cie_papers_appeared: 0,
          see_papers_appeared: 0,
          questions_with_marks: 0,
          total_marks: 0,
          avg_marks: 0.0,
          last_appeared_year: null,
          years_appeared: [],
          repeat_count: 0,
          priority_score: 0.0,
          priority_category: 'INSUFFICIENT_DATA' as const,
          priority_label: 'INSUFFICIENT DATA',
          score_breakdown: {
            frequency_score: 0.0,
            marks_score: 0.0,
            recency_score: 0.0,
            repeat_bonus: 0.0,
          },
          why_important: 'Not yet appeared in analysed papers.',
        },
      ],
    },
  ],
  repeated_clusters: [],
  recommendations: {
    study_first: [
      {
        topic_id: 't-1',
        topic_title: 'Process Concept',
        unit_number: 1,
        unit_title: 'Process Management',
        priority_score: 90.0,
      },
    ],
    frequent_repeats: [],
    revision_order: [],
    coverage_gaps: [],
    total_official_topics: 3,
    appeared_topic_count: 2,
    verified_covered_topics: 2,
    insufficient_data: false,
    syllabus_status: 'AVAILABLE' as const,
  },
  bookmarked_topic_ids: [],
  topic_progress: [
    {
      topic_key: 'process-concept',
      topic_title: 'Process Concept',
      status: 'LEARNED',
      explanation: null,
      updated_at: '2026-11-29T10:00:00Z',
    },
  ],
  calculated_at: '2026-11-29T10:00:00Z',
}

describe('StudentPyqInsights Page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.subjects = [
      { id: 'sub-1', code: 'CS235AT', name: 'Operating Systems' },
      { id: 'sub-2', code: 'CS238DL', name: 'Applied Design Thinking Lab' },
    ]
    mocks.listBookmarkedTopics.mockResolvedValue({ items: [], total: 0 })
    mocks.bookmarkTopic.mockResolvedValue({ message: 'Topic bookmarked', topic_id: 't-1', bookmarked: true })
    mocks.removeTopicBookmark.mockResolvedValue({ message: 'Removed', topic_id: 't-1', bookmarked: false })
    mocks.updateTopicProgress.mockResolvedValue({ status: 'NEEDS_REVISION' })
  })

  it('renders overview coverage, official SEE scheme, subtopics, score breakdown, and hydrated learning status without SEE paper-count warning', async () => {
    mocks.getStudentAnalysis.mockResolvedValue(fullAnalysisPayload)

    render(<StudentPyqInsights />)

    expect(screen.getByText('Important Topics & Syllabus Analysis')).toBeInTheDocument()

    await waitFor(() => {
      expect(screen.getAllByText('66.7%').length).toBeGreaterThanOrEqual(1)
      expect(screen.getByText('3 / 4')).toBeInTheDocument()
      expect(screen.getByRole('heading', { level: 3, name: 'Unit 1 — Process Management' })).toBeInTheDocument()
      expect(screen.getByRole('heading', { level: 3, name: 'Unit 2 — Memory Management' })).toBeInTheDocument()
      expect(screen.getAllByText('18 marks (Part B)').length).toBeGreaterThanOrEqual(1)
      expect(screen.getAllByText('Marks N/A').length).toBeGreaterThanOrEqual(1)
      expect(screen.getByText('Extended / Self-Learning')).toBeInTheDocument()
    })

    // Ensure Limited SEE / No SEE / Historical Examination Scope banners are never rendered
    expect(screen.queryByText(/Limited SEE Historical Scope/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/No SEE Paper Uploaded Yet/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/Historical Examination Scope/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/only 1 uploaded SEE paper/i)).not.toBeInTheDocument()

    // Default sort is Official Syllabus Order; Unit 2 wrapper expands to individual subtopics Demand Paging & Thrashing
    const headingsDefault = screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)
    expect(headingsDefault).toEqual(['Threads', 'Process Concept', 'Demand Paging', 'Thrashing'])

    // Switching sort to Priority Score places Process Concept (90) before Threads (25)
    fireEvent.change(screen.getByLabelText('Sort topics'), { target: { value: 'priority' } })
    const headingsPriority = screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)
    expect(headingsPriority).toEqual(['Process Concept', 'Threads', 'Demand Paging', 'Thrashing'])

    // Learning status hydrated from topic_progress on initial load
    const statusSelect = screen.getByLabelText('Learning status for Process Concept') as HTMLSelectElement
    expect(statusSelect.value).toBe('LEARNED')

    // Expand score breakdown
    const breakdownButtons = screen.getAllByRole('button', { name: /View score breakdown/i })
    fireEvent.click(breakdownButtons[0])
    expect(screen.getByText('Paper Frequency (40%)')).toBeInTheDocument()
    expect(screen.getByText('40 / 40')).toBeInTheDocument()
    expect(screen.getByText('Marks Yield (30%)')).toBeInTheDocument()
    expect(screen.getByText('20 / 30')).toBeInTheDocument()

    // Bookmark topic and verify state update
    const bookmarkButtons = screen.getAllByRole('button', { name: /Bookmark Topic/i })
    fireEvent.click(bookmarkButtons[0])
    await waitFor(() => {
      expect(mocks.bookmarkTopic).toHaveBeenCalledWith({ access_token: 'fake-token' }, 't-1')
    })

    // Collapse Unit 1
    const unit1Toggle = screen.getByRole('button', { name: /Unit 1 — Process Management/i })
    fireEvent.click(unit1Toggle)
    expect(screen.queryByRole('heading', { level: 4, name: 'Threads' })).not.toBeInTheDocument()
  })

  it('handles excluded subject and error recovery cleanly', async () => {
    mocks.getStudentAnalysis
      .mockRejectedValueOnce({ response: { data: { detail: 'Network timeout' } } })
      .mockResolvedValueOnce({
        subject_id: 'sub-2',
        subject_code: 'CS238DL',
        subject_name: 'Applied Design Thinking Lab',
        total_papers: 0,
        total_questions: 0,
        coverage_score: 0,
        syllabus_status: 'EXCLUDED',
        unit_stats: [],
        topic_insights: [],
        repeated_clusters: [],
        recommendations: {
          study_first: [],
          frequent_repeats: [],
          revision_order: [],
          coverage_gaps: [],
          insufficient_data: true,
          syllabus_status: 'EXCLUDED',
        },
        calculated_at: null,
      })

    render(<StudentPyqInsights />)

    expect(await screen.findByText('Network timeout')).toBeInTheDocument()

    // Switch subject to CS238DL
    fireEvent.change(screen.getByLabelText('Select Subject'), { target: { value: 'sub-2' } })
    expect(await screen.findByText('Theory Examination Exemption')).toBeInTheDocument()
    expect(screen.queryByText('Analysed Papers')).not.toBeInTheDocument()
  })

  it('shows neutral informational note for papers awaiting text extraction and zero SEE/uploaded papers without SEE warnings', async () => {
    // 2 uploaded papers without extractable text (1 CIE + 1 SEE)
    mocks.getStudentAnalysis
      .mockResolvedValueOnce({
        subject_id: 'sub-1',
        subject_code: 'CV232TA',
        subject_name: 'Environment and Sustainability',
        total_papers: 2,
        total_cie_papers: 1,
        total_see_papers: 1,
        total_questions: 0,
        coverage_score: 0,
        syllabus_status: 'AVAILABLE',
        data_availability: 'NO_QUESTIONS',
        unit_stats: [],
        topic_insights: [],
        repeated_clusters: [],
        recommendations: {
          study_first: [],
          frequent_repeats: [],
          revision_order: [],
          coverage_gaps: [],
          insufficient_data: false,
          syllabus_status: 'AVAILABLE',
        },
        calculated_at: null,
      })
      // 0 uploaded papers (0 CIE, 0 SEE)
      .mockResolvedValueOnce({
        subject_id: 'sub-2',
        subject_code: 'CS236AT',
        subject_name: 'Quantum Computing Essentials',
        total_papers: 0,
        total_cie_papers: 0,
        total_see_papers: 0,
        total_questions: 0,
        coverage_score: 0,
        syllabus_status: 'AVAILABLE',
        data_availability: 'NO_QUESTIONS',
        unit_stats: [],
        topic_insights: [],
        repeated_clusters: [],
        recommendations: {
          study_first: [],
          frequent_repeats: [],
          revision_order: [],
          coverage_gaps: [],
          insufficient_data: true,
          syllabus_status: 'AVAILABLE',
        },
        calculated_at: null,
      })
      // Multiple SEE papers (2 CIE, 3 SEE)
      .mockResolvedValueOnce({
        ...fullAnalysisPayload,
        total_papers: 5,
        total_cie_papers: 2,
        total_see_papers: 3,
      })

    render(<StudentPyqInsights />)

    // Awaiting extraction neutral Note (no warning styling, no SEE paper-count warning)
    const note = await screen.findByRole('status')
    expect(note).toHaveClass('insights-note')
    expect(note).not.toHaveClass('is-warning')
    expect(note).toHaveTextContent(
      'Note: 2 uploaded question paper(s) are awaiting text extraction.',
    )
    expect(screen.queryByText(/Limited SEE Historical Scope/i)).not.toBeInTheDocument()

    // Click Refresh Analysis to load 0-paper state (0 SEE papers)
    fireEvent.click(screen.getByRole('button', { name: /Refresh Analysis/i }))
    expect(
      await screen.findByText(/No examination papers indexed yet:/i),
    ).toBeInTheDocument()
    expect(screen.queryByText(/No SEE Paper Uploaded Yet/i)).not.toBeInTheDocument()

    // Click Refresh Analysis again to load multiple SEE papers (3 SEE papers) -> no Historical Examination Scope banner
    fireEvent.click(screen.getByRole('button', { name: /Refresh Analysis/i }))
    await waitFor(() => {
      expect(screen.getByText('2 CIE · 3 SEE uploaded')).toBeInTheDocument()
    })
    expect(screen.queryByText(/Historical Examination Scope/i)).not.toBeInTheDocument()
  })

  it('excludes CV232TA from the subject dropdown and selects another available subject safely', async () => {
    mocks.subjects = [
      { id: 'sub-cv', code: 'CV232TA', name: 'Environment and Sustainability' },
      { id: 'sub-1', code: 'CS235AT', name: 'Operating Systems' },
      { id: 'sub-ma', code: 'MA231TC', name: 'Linear Algebra and Probability Theory' },
    ]
    mocks.getStudentAnalysis.mockResolvedValue(fullAnalysisPayload)

    render(<StudentPyqInsights />)

    const select = screen.getByLabelText('Select Subject') as HTMLSelectElement
    const optionTexts = Array.from(select.options).map((opt) => opt.text)
    expect(optionTexts).not.toContain('CV232TA — Environment and Sustainability')
    expect(optionTexts).toEqual([
      'CS235AT — Operating Systems',
      'MA231TC — Linear Algebra and Probability Theory',
    ])
    expect(select.value).toBe('sub-1')

    await waitFor(() => {
      expect(mocks.getStudentAnalysis).toHaveBeenCalledWith(mocks.session, 'sub-1')
    })
    expect(mocks.getStudentAnalysis).not.toHaveBeenCalledWith(mocks.session, 'sub-cv')
  })
})
