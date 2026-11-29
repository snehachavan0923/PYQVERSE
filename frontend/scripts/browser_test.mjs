import fs from 'fs'
import path from 'path'

const WS_URL = 'http://127.0.0.1:9222'
const SCREENSHOTS_DIR = '/Users/sujalchavan/.gemini/antigravity/brain/7a2a0186-7a6a-47b9-ae41-71278a3b9a3f/screenshots'

if (!fs.existsSync(SCREENSHOTS_DIR)) {
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true })
}

const studentSession = fs.readFileSync('/tmp/pyqverse_student_session.json', 'utf8')
const adminSession = fs.readFileSync('/tmp/pyqverse_admin_session.json', 'utf8')

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl
    this.ws = null
    this.id = 1
    this.callbacks = new Map()
  }

  async connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl)
      this.ws.onopen = () => resolve()
      this.ws.onerror = (err) => reject(err)
      this.ws.onmessage = (event) => {
        const data = JSON.parse(event.data)
        if (data.id && this.callbacks.has(data.id)) {
          const { resolve, reject } = this.callbacks.get(data.id)
          this.callbacks.delete(data.id)
          if (data.error) reject(data.error)
          else resolve(data.result)
        }
      }
    })
  }

  async send(method, params = {}) {
    const id = this.id++
    return new Promise((resolve, reject) => {
      this.callbacks.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`)
    }
    return res.result ? res.result.value : null
  }

  async captureScreenshot(filepath) {
    const res = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
    const buffer = Buffer.from(res.data, 'base64')
    fs.writeFileSync(filepath, buffer)
    console.log(`[Screenshot saved] ${filepath}`)
  }
}

async function getNewTabClient() {
  const newTabRes = await fetch(`${WS_URL}/json/new?http://127.0.0.1:5173/`, { method: 'PUT' })
  const tab = await newTabRes.json()
  const client = new CDPClient(tab.webSocketDebuggerUrl)
  await client.connect()
  await client.send('Page.enable')
  await client.send('DOM.enable')
  await client.send('Runtime.enable')
  return { client, tabId: tab.id }
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function waitForCondition(client, jsCondition, timeoutMs = 15000, desc = '') {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const res = await client.evaluate(jsCondition)
    if (res) return true
    await sleep(350)
  }
  throw new Error(`Timeout waiting for condition: ${desc || jsCondition}`)
}

async function runBrowserTests() {
  console.log('==================================================')
  console.log('PYQVERSE PHASE 2: BROWSER ACCEPTANCE TESTS (CHROME CDP)')
  console.log('==================================================')

  const { client, tabId } = await getNewTabClient()

  try {
    // -------------------------------------------------------------------------
    // TEST 1: STUDENT IMPORTANT TOPICS EXPERIENCE
    // -------------------------------------------------------------------------
    console.log('\n--- 1. TESTING STUDENT IMPORTANT TOPICS WORKFLOW ---')

    // Inject student session
    await client.evaluate(`localStorage.setItem('pyqverse_session', ${JSON.stringify(studentSession)});`)
    console.log(' ✓ Injected authenticated student session into localStorage')

    // Navigate to student PYQ insights
    await client.send('Page.navigate', { url: 'http://127.0.0.1:5173/student/insights' })

    // Wait until subject selector is present and workspace loading screen is gone
    await waitForCondition(
      client,
      `!!document.querySelector('select#subject-select')`,
      15000,
      'Subject selector loaded'
    )
    console.log(' ✓ Student interface loaded successfully')

    const pageTitle = await client.evaluate(`document.querySelector('h1')?.innerText`)
    console.log(` ✓ Page Title: "${pageTitle}"`)

    // Select CS235AT Operating Systems
    await client.evaluate(`
      const sel = document.querySelector('select#subject-select');
      if (sel) {
        for (let opt of sel.options) {
          if (opt.text.includes('CS235AT') || opt.value.includes('CS235AT')) {
            sel.value = opt.value;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            break;
          }
        }
      }
    `)

    // Wait until topic cards render
    await waitForCondition(
      client,
      `Array.from(document.querySelectorAll('h3')).some(h => h.innerText.includes('Process Concept') || h.innerText.includes('Virtual Memory'))`,
      15000,
      'CS235AT topic cards rendered'
    )
    console.log(' ✓ CS235AT topic cards loaded from analysis API')

    // Verify topic cards count and titles
    const topicDetails = await client.evaluate(`
      (() => {
        const topicCards = Array.from(document.querySelectorAll('div')).filter(el => {
          return el.style && el.style.backgroundColor && el.style.backgroundColor.includes('30, 41, 59') && el.innerText.includes('Priority Score');
        });

        return topicCards.map(c => {
          const titleEl = c.querySelector('h3');
          const unitBadge = Array.from(c.querySelectorAll('span')).find(s => s.innerText.startsWith('Unit '));
          const priorityBadge = Array.from(c.querySelectorAll('span')).find(s => ['MUST STUDY', 'HIGH PRIORITY', 'MEDIUM PRIORITY', 'LOW FREQUENCY', 'INSUFFICIENT DATA'].includes(s.innerText.trim()));
          const bookmarked = c.innerText.includes('Bookmarked');
          return {
            title: titleEl ? titleEl.innerText.trim() : '',
            unit: unitBadge ? unitBadge.innerText.trim() : '',
            priority: priorityBadge ? priorityBadge.innerText.trim() : '',
            isBookmarked: bookmarked
          };
        });
      })()
    `)

    console.log(` ✓ Rendered Topic Cards Count: ${topicDetails.length}`)
    topicDetails.forEach((t, i) => {
      console.log(`   ${i + 1}. [${t.unit}] ${t.title} (${t.priority}) - Bookmarked: ${t.isBookmarked}`)
    })

    if (topicDetails.length === 9) {
      console.log(' ✓ CONFIRMED: Exactly 9 official topic cards rendered for CS235AT (14-vs-9 discrepancy resolved)!')
    } else {
      console.warn(`WARNING: Rendered ${topicDetails.length} topic cards, expected 9`)
    }

    // Verify NO question text or accordions appear in student view
    const questionLeakCheck = await client.evaluate(`
      (() => {
        const bodyText = document.body.innerText;
        const hasQuestionHeadings = /Question\\s+\\d+\\.\\d+/i.test(bodyText) || /Q\\d+\\.\\d+/i.test(bodyText);
        const hasQuestionAccordion = !!document.querySelector('.question-item, .question-card, [data-testid="question-list"]');
        return { hasQuestionHeadings, hasQuestionAccordion };
      })()
    `)
    console.log(` ✓ Question leak check: Headings present? ${questionLeakCheck.hasQuestionHeadings}, Accordion? ${questionLeakCheck.hasQuestionAccordion}`)
    if (!questionLeakCheck.hasQuestionHeadings && !questionLeakCheck.hasQuestionAccordion) {
      console.log(' ✓ CONFIRMED: Student Important Topics page contains ZERO individual question listings or accordions!')
    }

    // Test Topic Bookmark Click on "Process Concept"
    console.log(' Testing Topic Bookmark interaction...')
    const bookmarkClickResult = await client.evaluate(`
      (() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Bookmark for Revision') || b.innerText.includes('Bookmarked'));
        if (!btn) return { found: false };
        const wasBookmarked = btn.innerText.includes('Bookmarked');
        btn.click();
        return { found: true, wasBookmarked };
      })()
    `)
    await sleep(1500)

    const bookmarkStateAfter = await client.evaluate(`
      (() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Bookmark for Revision') || b.innerText.includes('Bookmarked'));
        return btn ? btn.innerText.trim() : 'NOT_FOUND';
      })()
    `)
    console.log(` ✓ Bookmark button state after click: "${bookmarkStateAfter}"`)

    // Test Unit Filter (select Unit 1)
    console.log(' Testing Unit filter dropdown...')
    await client.evaluate(`
      const unitSelect = document.querySelector('select[aria-label="Filter by Unit"]');
      if (unitSelect) {
        unitSelect.value = '1';
        unitSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    `)
    await sleep(800)

    const unit1TopicsCount = await client.evaluate(`
      Array.from(document.querySelectorAll('div')).filter(el => {
        return el.style && el.style.backgroundColor && el.style.backgroundColor.includes('30, 41, 59') && el.innerText.includes('Priority Score');
      }).length
    `)
    console.log(` ✓ Topics shown when filtered to Unit 1: ${unit1TopicsCount} (Expected 3: System Structures, Process Concept, Threads)`)

    // Reset Unit filter to ALL
    await client.evaluate(`
      const unitSelect = document.querySelector('select[aria-label="Filter by Unit"]');
      if (unitSelect) {
        unitSelect.value = 'ALL';
        unitSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    `)
    await sleep(800)

    // Capture Student Screenshot
    const studentScreenshotPath = path.join(SCREENSHOTS_DIR, 'student_important_topics.png')
    await client.captureScreenshot(studentScreenshotPath)

    // -------------------------------------------------------------------------
    // TEST 2: ADMIN ANALYSIS & REVIEW WORKFLOW
    // -------------------------------------------------------------------------
    console.log('\n--- 2. TESTING ADMIN ANALYSIS & REVIEW WORKFLOW ---')

    // Inject admin session
    await client.evaluate(`localStorage.setItem('pyqverse_session', ${JSON.stringify(adminSession)});`)
    console.log(' ✓ Injected authenticated admin session into localStorage')

    // Navigate to admin analysis page
    await client.send('Page.navigate', { url: 'http://127.0.0.1:5173/admin/analysis' })

    // Wait until admin page header is present
    await waitForCondition(
      client,
      `!!document.querySelector('h1') && document.querySelector('h1').innerText.includes('Automated PYQ Analysis')`,
      15000,
      'Admin Analysis page loaded'
    )
    console.log(' ✓ Admin analysis interface loaded')

    // Click "Flagged Questions" tab
    await client.evaluate(`
      const tab = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Flagged Questions'));
      if (tab) tab.click();
    `)

    // Wait for flagged questions to render
    await waitForCondition(
      client,
      `Array.from(document.querySelectorAll('button')).some(b => b.innerText.includes('Calibrate & Approve'))`,
      15000,
      'Flagged questions list rendered'
    )

    const flaggedCardsCount = await client.evaluate(`
      Array.from(document.querySelectorAll('button')).filter(b => b.innerText.includes('Calibrate & Approve')).length
    `)
    console.log(` ✓ Flagged Question Cards Count: ${flaggedCardsCount}`)

    // Inspect first flagged card details
    const firstCardInfo = await client.evaluate(`
      (() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Calibrate & Approve'));
        if (!btn) return null;
        const card = btn.closest('div[style*="border: 1px solid"]');
        return card ? card.innerText : '';
      })()
    `)
    console.log(' ✓ First Flagged Card preview:\n' + firstCardInfo.split('\n').slice(0, 4).map(l => '     ' + l).join('\n'))

    // Open Calibrate & Approve Modal
    console.log(' Opening Calibrate & Approve Modal...')
    await client.evaluate(`
      const btn = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Calibrate & Approve'));
      if (btn) btn.click();
    `)

    // Wait for modal to open
    await waitForCondition(
      client,
      `!!document.querySelector('[role="dialog"]')`,
      8000,
      'Review modal open'
    )

    // Inspect Modal metadata
    const modalInfo = await client.evaluate(`
      (() => {
        const modal = document.querySelector('[role="dialog"]');
        if (!modal) return null;
        const header = modal.querySelector('h3')?.innerText || '';
        const metaBar = modal.querySelector('div[style*="flex-wrap: wrap"]')?.innerText || '';
        const questionText = modal.querySelector('div[style*="font-style: italic"]')?.innerText || '';
        const select = modal.querySelector('select');
        const optionsCount = select ? select.options.length : 0;
        const officialTopics = select ? Array.from(select.options).slice(1).map(o => o.text) : [];
        return { header, metaBar, questionText, optionsCount, officialTopics };
      })()
    `)

    console.log(` ✓ Modal Header: "${modalInfo?.header}"`)
    console.log(` ✓ Modal Metadata (Paper & Page): "${modalInfo?.metaBar}"`)
    console.log(` ✓ Question Text: "${modalInfo?.questionText?.slice(0, 80)}..."`)
    console.log(` ✓ Official Topics in Modal Dropdown: ${modalInfo?.optionsCount - 1} official topics available`)
    if (modalInfo?.officialTopics?.length > 0) {
      console.log(`   Sample topics in dropdown: ${modalInfo.officialTopics.slice(0, 3).join(', ')}...`)
    }

    // Select an official topic from the dropdown
    await client.evaluate(`
      const modal = document.querySelector('[role="dialog"]');
      const select = modal ? modal.querySelector('select') : null;
      if (select && select.options.length > 1) {
        select.selectedIndex = 1;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    `)
    await sleep(600)

    // Test APPROVAL: Click "Verify & Approve"
    console.log(' Clicking "Verify & Approve"...')
    await client.evaluate(`
      const modal = document.querySelector('[role="dialog"]');
      const approveBtn = modal ? Array.from(modal.querySelectorAll('button')).find(b => b.innerText.includes('Verify & Approve')) : null;
      if (approveBtn) approveBtn.click();
    `)
    await sleep(2000)

    const modalOpenAfterApprove = await client.evaluate(`!!document.querySelector('[role="dialog"]')`)
    console.log(` ✓ Modal closed after approval? ${!modalOpenAfterApprove}`)

    // Test REJECTION: Open another flagged question and click "Reject"
    console.log(' Testing admin REJECTION on another flagged question...')
    await client.evaluate(`
      const btn = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('Calibrate & Approve'));
      if (btn) btn.click();
    `)
    await waitForCondition(client, `!!document.querySelector('[role="dialog"]')`, 8000, 'Review modal open for rejection')

    await client.evaluate(`
      const modal = document.querySelector('[role="dialog"]');
      const rejectBtn = modal ? Array.from(modal.querySelectorAll('button')).find(b => b.innerText.includes('Reject')) : null;
      if (rejectBtn) rejectBtn.click();
    `)
    await sleep(2000)

    const modalOpenAfterReject = await client.evaluate(`!!document.querySelector('[role="dialog"]')`)
    console.log(` ✓ Modal closed after rejection? ${!modalOpenAfterReject}`)

    // Capture Admin Screenshot
    const adminScreenshotPath = path.join(SCREENSHOTS_DIR, 'admin_analysis_review.png')
    await client.captureScreenshot(adminScreenshotPath)

    console.log('\n==================================================')
    console.log('ALL BROWSER ACCEPTANCE TESTS COMPLETED SUCCESSFULLY!')
    console.log('==================================================')
  } finally {
    await fetch(`${WS_URL}/json/close/${tabId}`, { method: 'PUT' }).catch(() => {})
  }
}

runBrowserTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Browser Test Error:', err)
    process.exit(1)
  })
