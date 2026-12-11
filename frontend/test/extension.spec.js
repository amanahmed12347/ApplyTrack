import { randomUUID } from 'node:crypto'
import { mkdtemp, cp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, test, expect } from '@playwright/test'
import { extract } from '../../extension/content/extract.js'
import { linkedin } from '../../extension/content/linkedin.js'
import { indeed } from '../../extension/content/indeed.js'
import { naukri } from '../../extension/content/naukri.js'

const structured = data => '<script type="application/ld+json">' + JSON.stringify(data).replaceAll('<', '\\u003c') + '</script>'
const posting = (url, title = 'Platform Engineer') => ({
  '@type': 'JobPosting', url, title, hiringOrganization: { name: 'Example Careers' },
  description: '<p>Build reliable products.</p><script>malicious text</script><p>Work on a team.</p>',
  baseSalary: { currency: 'USD', value: { minValue: 80000, maxValue: 90000, unitText: 'YEAR' } },
  employmentType: 'FULL_TIME', jobLocationType: 'TELECOMMUTE',
})

test('extracts sanitized job fixtures and selects the requested posting', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Same parser in both projects')
  const linkedInDetail = 'https://www.linkedin.com/jobs/view/platform-engineer-123/'
  const linkedInSearch = 'https://www.linkedin.com/jobs/search/?keywords=engineer&currentJobId=123'
  const indeedUrl = 'https://www.indeed.com/jobs?vjk=abc1230123456789'
  const naukriUrl = 'https://www.naukri.com/job-listings-platform-engineer-180123'
  const genericUrl = 'https://example.test/careers/platform?posting=123'
  const genericSpa = genericUrl + '&layout=spa'
  const fixtures = [
    [linkedin, linkedInDetail, '<h1 class="top-card-layout__title">Platform Engineer</h1><a class="topcard__org-name-link">Example Careers</a>'],
    [linkedin, linkedInSearch, '<div class="job-card">Wrong posting</div>' + structured([
      posting('https://www.linkedin.com/jobs/view/111/', 'Wrong Posting'),
      posting('https://www.linkedin.com/jobs/view/123/'),
    ])],
    [indeed, indeedUrl, '<h1 data-testid="jobsearch-JobInfoHeader-title">Platform Engineer</h1><div data-testid="inlineHeader-companyName">Example Careers</div><div id="salaryInfoAndJobType">USD 80,000–90,000/year</div>'],
    [naukri, naukriUrl, '<section class="styles_jd-header"><h1 class="styles_jd-header-title">Platform Engineer</h1><div class="styles_comp-name"><a>Example Careers</a></div></section>'],
    [{}, genericUrl, structured(posting(genericUrl))],
    [{}, genericSpa + '#/jobs/123', structured([posting(genericSpa + '#/jobs/111', 'Wrong Posting'),
      posting(genericSpa + '#/jobs/123')])],
    [{}, genericUrl, '<script type="application/ld+json">{bad</script><main><h1>Platform Engineer</h1><span data-job-company>Example Careers</span></main>'],
  ]
  for (const [site, url, html] of fixtures) {
    const resource = url.split('#')[0]
    await page.route(resource, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }))
    await page.goto(url)
    const result = await page.evaluate(({ src, adapter, url }) => (0, eval)('(' + src + ')')(adapter, url, 0),
      { src: extract.toString(), adapter: { ...site, pathId: site.pathId?.source }, url })
    expect(result.fields).toMatchObject({ title: 'Platform Engineer', company: 'Example Careers' })
    expect(result.fields.description).not.toContain('malicious text')
    if (site === indeed) {
      expect(result.fields.postingUrl).toBe('https://www.indeed.com/viewjob?jk=abc1230123456789')
      expect(result.fields.salary).toMatchObject({ min: 80000, max: 90000, period: 'yearly' })
    }
    if (site === linkedin) expect(result.fields.externalPostingId).toBe('123')
    if (site === naukri) expect(result.fields.externalPostingId).toBe('180123')
    if (html.includes('JobPosting')) expect(result.fields).toMatchObject({ employmentType: 'full_time', workMode: 'remote' })
    if (url.includes('#/')) expect(result.fields.postingUrl).toBe(url)
    await page.unroute(resource)
  }
  await page.route(linkedInSearch, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body:
    '<section class="job-details-jobs-unified-top-card"><h1 class="job-details-jobs-unified-top-card__job-title">' +
      '<a href="/jobs/view/111/">Previous role</a></h1><p class="job-details-jobs-unified-top-card__company-name">Wrong Company</p></section>',
  }))
  await page.goto(linkedInSearch)
  const stale = await page.evaluate(({ src, adapter }) => (0, eval)('(' + src + ')')(adapter, location.href, 0),
    { src: extract.toString(), adapter: { ...linkedin, pathId: linkedin.pathId.source } })
  expect(stale.fields.title).toBe('')
  expect(stale.warnings.join(' ')).toContain('different posting')
  await page.setContent('<div id="delayed"></div>')
  const delayed = await page.evaluate(({ src }) => {
    setTimeout(() => {
      const node = document.querySelector('#delayed')
      node.innerHTML = '<main><h1>Platform Engineer</h1><span data-job-company>Example Careers</span></main>'
    }, 150)
    return (0, eval)('(' + src + ')')({}, location.href)
  }, { src: extract.toString() })
  expect(delayed.fields.company).toBe('Example Careers')
  await page.setContent('<main><p>Unsupported page</p></main>' + structured([
    posting('https://example.test/other/one'), posting('https://example.test/other/two'),
  ]))
  const unsupported = await page.evaluate(({ src }) => (0, eval)('(' + src + ')')({}, location.href, 0), { src: extract.toString() })
  expect(unsupported.fields.title).toBe('')
  expect(unsupported.warnings.join(' ')).toContain('Multiple postings')
})

test('LinkedIn search-results waits for the selected panel and keeps fields from one job', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Same parser in both projects')
  const url = 'https://www.linkedin.com/jobs/search-results/?currentJobId=4491852153'
  const pane = (id, title, company, location, mode) => `
    <section data-view-name="job-details" data-job-id="${id}">
      <h1><a href="/jobs/view/${id}/">${title}</a></h1>
      <a href="/company/example/">${company}</a>
      <span data-testid="job-location">${location}</span>
      <div class="job-details-preferences"><button>${mode}</button><button>Internship</button></div>
      <div id="job-details">${company} internship description</div>
    </section>`
  const brim = pane('4491852153', 'Engineering Intern', 'Brim Financial', 'Canada', 'Remote')
  const other = pane('222', 'Software Engineer Intern', 'Drinks Food Life', 'Brooklyn, NY', 'On-site')
  const cards = `<ul><li data-occludable-job-id="222">
    <a href="/jobs/view/222/">Software Engineer Intern</a>
    <span class="artdeco-entity-lockup__subtitle">Drinks Food Life</span>
    <span class="artdeco-entity-lockup__caption">Brooklyn, NY</span>
  </li></ul>`
  await page.route(url, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: cards + '<main>' + other + '</main>' }))
  await page.goto(url)
  const config = { src: extract.toString(), adapter: { ...linkedin, pathId: linkedin.pathId.source } }
  const before = await page.evaluate(({ src, adapter }) => (0, eval)('(' + src + ')')(adapter, location.href, 0), config)
  expect(before.fields).toMatchObject({ company: '', title: '', description: '' })
  const after = await page.evaluate(({ src, adapter, html }) => {
    setTimeout(() => { document.querySelector('main').innerHTML = html }, 180)
    return (0, eval)('(' + src + ')')(adapter, location.href)
  }, { ...config, html: brim })
  expect(after.fields).toMatchObject({
    company: 'Brim Financial', title: 'Engineering Intern', location: 'Canada', workMode: 'remote',
    employmentType: 'internship', description: 'Brim Financial internship description', externalPostingId: '4491852153',
    postingUrl: 'https://www.linkedin.com/jobs/view/4491852153/',
  })
  const cardOnly = await page.evaluate(({ src, adapter }) => {
    history.replaceState(null, '', '/jobs/search-results/')
    document.querySelector('li').setAttribute('aria-selected', 'true')
    return (0, eval)('(' + src + ')')(adapter, location.href, 0)
  }, config)
  expect(cardOnly.fields).toMatchObject({ company: 'Drinks Food Life', location: 'Brooklyn, NY', externalPostingId: '222', description: '' })
  const switched = await page.evaluate(({ src, adapter, html }) => {
    document.querySelector('main').innerHTML = html
    return (0, eval)('(' + src + ')')(adapter, location.href, 0)
  }, { ...config, html: other })
  expect(switched.fields).toMatchObject({ company: 'Drinks Food Life', location: 'Brooklyn, NY',
    workMode: 'on_site', description: 'Drinks Food Life internship description', externalPostingId: '222' })
})

test('extracts a public LinkedIn detail page when the employer is a plain text span', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Same parser in both projects')
  const url = 'https://ca.linkedin.com/jobs/view/engineering-intern-at-example-4491852153'
  await page.route(url, route => route.fulfill({ contentType: 'text/html', body: `
    <section class="top-card-layout">
      <h1 class="top-card-layout__title">Engineering Intern</h1>
      <span class="topcard__flavor">Example Company</span>
      <span class="topcard__flavor topcard__flavor--bullet">Canada</span>
    </section>
    <div class="show-more-less-html__markup"><p>About the role</p><p>Remote (Canada ET) | Internship</p></div>
    <ul><li class="description__job-criteria-item"><h3>Employment type</h3>
      <span class="description__job-criteria-text">Internship</span></li></ul>`,
  }))
  await page.goto(url)
  const result = await page.evaluate(({ src, adapter }) => (0, eval)('(' + src + ')')(adapter, location.href, 0),
    { src: extract.toString(), adapter: { ...linkedin, pathId: linkedin.pathId.source } })
  expect(result.fields).toMatchObject({ title: 'Engineering Intern', company: 'Example Company', location: 'Canada',
    workMode: 'remote', employmentType: 'internship', externalPostingId: '4491852153' })
  expect(result.fields.description).toContain('About the role')
})

async function popupSession(cdp, worker) {
  await expect.poll(async () => {
    try {
      await worker.evaluate(() => globalThis.chrome.action.openPopup())
      return true
    } catch {
      return false
    }
  }, { timeout: 8000 }).toBe(true)
  let target
  await expect.poll(async () => {
    target = (await cdp.send('Target.getTargets')).targetInfos.find(item => item.url.endsWith('/popup.html'))
    return Boolean(target)
  }).toBe(true)
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId })
  let sequence = 0
  return {
    async request(method, params) {
      const id = ++sequence
      let listener
      const outcome = new Promise(resolve => {
        listener = event => {
          if (event.sessionId !== sessionId) return
          const message = JSON.parse(event.message)
          if (message.id === id) resolve(message.result)
        }
        cdp.on('Target.receivedMessageFromTarget', listener)
      })
      try {
        await cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({
          id, method, params,
        }) })
        const result = await outcome
        if (result?.exceptionDetails) throw new Error('Popup evaluation failed')
        return result?.result?.value
      } finally {
        cdp.off('Target.receivedMessageFromTarget', listener)
      }
    },
    evaluate(expression) {
      return this.request('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    },
    async pasteToken() {
      await this.evaluate('document.querySelector("[name=token]").focus(); document.activeElement.select()')
      await this.request('Input.dispatchKeyEvent', {
        type: 'rawKeyDown', key: 'v', code: 'KeyV', modifiers: 2, windowsVirtualKeyCode: 86, commands: ['paste'],
      })
      await this.request('Input.dispatchKeyEvent', { type: 'keyUp', key: 'v', code: 'KeyV', modifiers: 2, windowsVirtualKeyCode: 86 })
    },
    async close() {
      await cdp.send('Target.closeTarget', { targetId: target.targetId })
      await expect.poll(async () => (await cdp.send('Target.getTargets')).targetInfos
        .some(item => item.targetId === target.targetId)).toBe(false)
    },
  }
}

test('loaded MV3 extension pairs, reviews, saves, retries and respects account revocation', async ({ baseURL }, info) => {
  test.skip(info.project.name !== 'desktop', 'Chrome extension popup uses desktop Chromium')
  test.setTimeout(90000)
  const folder = await mkdtemp(join(tmpdir(), 'applytrack-extension-test-'))
  const unpacked = join(folder, 'extension')
  let context
  try {
    await cp(resolve('extension'), unpacked, { recursive: true })
    // The synthetic LinkedIn tab is activated by automation, not a toolbar click.
    const manifestPath = join(unpacked, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.host_permissions.push('https://www.linkedin.com/*')
    await writeFile(manifestPath, JSON.stringify(manifest))
    await writeFile(join(unpacked, 'origins.js'),
      'export const apiOrigin = ' + JSON.stringify(baseURL) + '\nexport const webOrigin = apiOrigin\n')
    const launch = () => chromium.launchPersistentContext(join(folder, 'profile'), {
      channel: 'chromium',
      args: ['--disable-extensions-except=' + unpacked, '--load-extension=' + unpacked],
    })
    context = await launch()
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const web = context.pages()[0]
    const email = randomUUID() + '@extension-browser.example.test'
    const password = randomUUID()
    const request = context.request
    const account = async (path, data) => {
      const csrf = await (await request.get(baseURL + '/api/v1/auth/csrf')).json()
      return request.post(baseURL + '/api/v1/auth/' + path, {
        data, headers: { Origin: baseURL, 'X-CSRF-Token': csrf.data.token },
      })
    }
    expect((await account('register', { email, password, displayName: 'Extension Test' })).status()).toBe(201)
    expect((await account('login', { email, password })).status()).toBe(200)
    await web.goto(baseURL + '/workspace/security')
    await web.getByLabel('Confirm password for extension').fill(password)
    await web.getByRole('button', { name: 'Authorize Chrome extension' }).click()
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL })
    const tokenField = web.locator('#extension-token')
    await expect(tokenField).toHaveAttribute('type', 'password')
    await web.evaluate(() => navigator.clipboard.writeText('Previous clipboard contents'))
    await tokenField.focus()
    await web.keyboard.press('Control+a')
    await web.keyboard.press('Control+c')
    // Chromium suppresses native copy from a password field.
    expect(await web.evaluate(async () => (await navigator.clipboard.readText()) === 'Previous clipboard contents')).toBe(true)
    await web.getByRole('button', { name: 'Show token', exact: true }).click()
    await expect(tokenField).toHaveAttribute('type', 'text')
    await web.getByRole('button', { name: 'Hide token', exact: true }).click()
    await expect(tokenField).toHaveAttribute('type', 'password')

    const url = 'https://www.linkedin.com/jobs/search-results/?currentJobId=4491852153'
    const pane = (id, title, company) => `<section data-view-name="job-details" data-job-id="${id}">
      <h1><a href="/jobs/view/${id}/">${title}</a></h1>
      <a href="/company/example/">${company}</a><span data-testid="job-location">Canada</span>
      <div id="job-details">Work with the engineering team.</div>
    </section>`
    const first = pane('4491852153', 'Platform Engineer', 'Example Careers')
    const tab = await context.newPage()
    await tab.route(url, route => route.fulfill({
      contentType: 'text/html; charset=utf-8', body: '<main>' + first + '</main>',
    }))
    await tab.goto(url)
    await tab.bringToFront()
    const cdp = await context.newCDPSession(tab)
    let popup = await popupSession(cdp, worker)
    await expect.poll(() => popup.evaluate('document.querySelector("#pair").hidden')).toBe(false)
    await popup.pasteToken()
    await popup.evaluate('document.querySelector("#pair-form button").click()')
    await expect.poll(() => popup.evaluate('document.body.textContent.includes("This clipboard text is not an ApplyTrack pairing token.")')).toBe(true)
    await popup.close()
    await web.bringToFront()
    await web.getByRole('button', { name: 'Copy token', exact: true }).click()
    await expect(web.getByText('Pairing token copied.')).toBeVisible()
    await tab.bringToFront()
    popup = await popupSession(cdp, worker)
    await popup.pasteToken()
    await popup.evaluate('document.querySelector("#pair-form button").click()')
    await expect.poll(() => popup.evaluate('document.querySelector("#connection").textContent')).toContain('Connected')
    await expect.poll(() => popup.evaluate('document.querySelector("#job [name=company]").value')).toBe('Example Careers')
    await popup.close()
    await tab.evaluate(html => {
      history.replaceState(null, '', '/jobs/search-results/?currentJobId=222')
      document.querySelector('main').innerHTML = html
    }, pane('222', 'Software Engineer Intern', 'Second Employer'))
    popup = await popupSession(cdp, worker)
    await expect.poll(() => popup.evaluate('document.querySelector("#job [name=company]").value')).toBe('Second Employer')
    await tab.evaluate(html => {
      history.replaceState(null, '', '/jobs/search-results/?currentJobId=4491852153')
      document.querySelector('main').innerHTML = html
    }, first)
    await popup.evaluate('document.querySelector("#extract").click(); true')
    await expect.poll(() => popup.evaluate('document.querySelector("#job [name=company]").value')).toBe('Example Careers')
    await expect.poll(() => popup.evaluate('document.querySelector("#ai-availability").textContent')).toContain('unavailable')
    await popup.close()
    await context.route(baseURL + '/api/v1/extension/ping', async route => {
      const response = await route.fetch()
      const json = await response.json()
      if (json.data) json.data.aiSearch = true
      await route.fulfill({ response, json })
    })
    let searches = 0
    let finishSearch
    let finishRefresh
    const searchGate = new Promise(resolve => { finishSearch = resolve })
    const refreshGate = new Promise(resolve => { finishRefresh = resolve })
    await context.route(baseURL + '/api/v1/extension/extract-job', async route => {
      const refresh = ++searches === 2
      const normalized = 'https://www.linkedin.com/jobs/view/4491852153/'
      expect(route.request().postDataJSON()).toEqual({
        jobUrl: normalized, consent: true, genericApproved: false, refresh,
      })
      await (refresh ? refreshGate : searchGate)
      await route.fulfill({ json: { data: {
        identity: normalized, normalizedJobUrl: normalized, matchStatus: 'exact_match', platform: 'LinkedIn',
        externalJobId: '4491852153', job: { workMode: refresh ? 'hybrid' : 'remote', location: 'Different region' },
        sources: [{ id: 'posting', url: normalized, title: 'Matching public posting' }], warnings: ['Review the extracted fields.'],
      } } })
    })
    popup = await popupSession(cdp, worker)
    await expect.poll(() => popup.evaluate('document.querySelector("#ai-enabled").disabled')).toBe(false)
    await popup.evaluate('document.querySelector("#extraction-options").open = true; document.querySelector("#ai-enabled").click()')
    await expect.poll(() => popup.evaluate('document.querySelector("#extraction-mode").value')).toBe('hybrid')
    await popup.evaluate('document.querySelector("#extract").click()')
    await expect.poll(() => popup.evaluate('document.querySelector("#extract").disabled')).toBe(false)
    expect(searches).toBe(0)
    await popup.evaluate(`(() => {
      const mode = document.querySelector('#extraction-mode')
      mode.value = 'ai'
      mode.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await expect.poll(() => popup.evaluate('document.querySelector("#extraction-mode").disabled')).toBe(false)
    await popup.evaluate('document.querySelector("#extract").click()')
    await expect.poll(() => popup.evaluate('document.querySelector("#ai-progress").textContent')).toContain('verifying sources')
    await popup.close()
    popup = await popupSession(cdp, worker)
    await expect.poll(() => popup.evaluate('document.querySelector("#ai-progress").textContent')).toContain('verifying sources')
    finishSearch()
    await expect.poll(() => popup.evaluate('document.querySelector("[name=workMode]").value')).toBe('remote')
    await expect.poll(() => popup.evaluate('document.querySelector("[name=location]").value')).toBe('Canada')
    expect(await popup.evaluate('document.querySelector("#ai-conflicts").textContent')).toContain('Different region')
    expect(await popup.evaluate('document.querySelector("#ai-sources a").textContent')).toContain('Matching public posting')
    expect(searches).toBe(1)
    await popup.evaluate('document.querySelector("#search-ai").click()')
    await expect.poll(() => searches).toBe(2)
    await tab.evaluate(html => {
      history.replaceState(null, '', '/jobs/search-results/?currentJobId=222')
      document.querySelector('main').innerHTML = html
    }, pane('222', 'Software Engineer Intern', 'Second Employer'))
    finishRefresh()
    await expect.poll(() => popup.evaluate('document.querySelector("#ai-progress").textContent')).toContain('selected job changed')
    expect(await popup.evaluate('document.querySelector("[name=workMode]").value')).toBe('remote')
    await tab.evaluate(html => {
      history.replaceState(null, '', '/jobs/search-results/?currentJobId=4491852153')
      document.querySelector('main').innerHTML = html
    }, first)
    await popup.evaluate('document.querySelector("#extraction-options").open = true; document.querySelector("#ai-enabled").click()')
    await expect.poll(() => popup.evaluate('document.querySelector("#extraction-mode").value')).toBe('page')
    await popup.evaluate(`(() => {
      const title = document.querySelector("#job [name=title]")
      title.value = "Reviewed Platform Engineer"
      title.dispatchEvent(new Event("input", { bubbles: true }))
      return true
    })()`)
    await popup.close()
    popup = await popupSession(cdp, worker)
    await expect.poll(() => popup.evaluate('document.querySelector("#job [name=title]").value')).toBe('Reviewed Platform Engineer')

    // Drop only the first response after the backend commits it. The worker must retry the same key.
    let dropped = false
    await context.route(baseURL + '/api/v1/extension/applications', async route => {
      if (dropped) return route.continue()
      const response = await route.fetch()
      expect(response.status()).toBe(201)
      dropped = true
      await route.abort()
    })
    await popup.evaluate('document.querySelector("#job").requestSubmit(); true')
    await expect.poll(() => popup.evaluate('document.querySelector("#save").textContent')).toBe('Retry save')
    await popup.close()
    await cdp.send('ServiceWorker.enable')
    await cdp.send('ServiceWorker.stopAllWorkers')
    await cdp.send('ServiceWorker.startWorker', { scopeURL: new URL('.', worker.url()).href })
    popup = await popupSession(cdp, worker)
    await expect.poll(() => popup.evaluate('document.querySelector("#save").textContent')).toBe('Retry save')
    await popup.evaluate('document.querySelector("#job").requestSubmit(); true')
    await expect.poll(() => popup.evaluate('document.querySelector("#saved-name").textContent'))
      .toBe('Reviewed Platform Engineer · Example Careers')

    const opened = context.waitForEvent('page')
    await popup.evaluate('document.querySelector("#open-saved").click(); true').catch(() => {})
    const details = await opened
    await expect(details.getByRole('heading', { name: 'Reviewed Platform Engineer' })).toBeVisible()
    await web.goto(baseURL + '/workspace')
    await expect(web.getByText('Reviewed Platform Engineer').first()).toBeVisible()

    await tab.bringToFront()
    popup = await popupSession(cdp, worker)
    await expect.poll(() => popup.evaluate('document.querySelector("#complete").hidden')).toBe(false)
    await popup.evaluate('document.querySelector("#new-job").click(); true')
    await expect.poll(() => popup.evaluate('document.querySelector("#review").hidden')).toBe(false)
    await popup.evaluate('document.querySelector("#job").requestSubmit(); true')
    await expect.poll(() => popup.evaluate('document.querySelector("#matches").textContent')).toContain('already saved')
    await popup.evaluate(`(() => {
      const title = document.querySelector('#job [name=title]')
      title.value = 'Do not save this stale draft'
      title.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`)
    await popup.close()
    const unsupportedUrl = baseURL + '/fixture-unsupported'
    await tab.route(unsupportedUrl, route => route.fulfill({
      contentType: 'text/html; charset=utf-8', body: '<p>This page has no job details.</p>',
    }))
    await tab.goto(unsupportedUrl)
    popup = await popupSession(cdp, worker)
    await expect.poll(() => popup.evaluate('document.querySelector("#notice").textContent')).toContain('active page changed')
    await popup.evaluate('document.querySelector("#job").requestSubmit(); true')
    await expect.poll(() => popup.evaluate('document.querySelector("#notice").textContent')).toContain('Re-extract before saving')
    await popup.evaluate('document.querySelector("#extract").click(); true')
    await expect.poll(() => popup.evaluate('document.querySelector("#job [name=company]").value')).toBe('')
    await expect.poll(() => popup.evaluate('document.querySelector("#extraction").textContent')).toContain('enter them below')
    await popup.close()

    await web.goto(baseURL + '/workspace/security')
    await web.getByRole('listitem').filter({ hasText: 'ApplyTrack Chrome extension' })
      .getByRole('button', { name: 'Revoke session' }).click()
    await expect(web.getByRole('listitem').filter({ hasText: 'ApplyTrack Chrome extension' })).toHaveCount(0)
    await tab.bringToFront()
    popup = await popupSession(cdp, worker)
    await expect.poll(() => popup.evaluate('document.querySelector("#notice").textContent')).toContain('revoked')
    const next = await (await account('extension-sessions', { currentPassword: password })).json()
    await popup.evaluate('document.querySelector("[name=token]").value = ' + JSON.stringify(next.data.token) +
      '; document.querySelector("#pair-form").requestSubmit(); true')
    await expect.poll(() => popup.evaluate('document.querySelector("#disconnect").hidden')).toBe(false)
    await popup.evaluate('document.querySelector("#disconnect").click(); true')
    await expect.poll(() => popup.evaluate('document.querySelector("#pair").hidden')).toBe(false)
    const ping = await request.get(baseURL + '/api/v1/extension/ping', {
      headers: { Authorization: 'Bearer ' + next.data.token },
    })
    expect(ping.status()).toBe(401)

    const beforeRestart = await (await account('extension-sessions', { currentPassword: password })).json()
    await popup.evaluate('document.querySelector("[name=token]").value = ' + JSON.stringify(beforeRestart.data.token) +
      '; document.querySelector("#pair-form").requestSubmit(); true')
    await expect.poll(() => popup.evaluate('document.querySelector("#disconnect").hidden')).toBe(false)
    await context.close()
    context = await launch()
    const restarted = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const restartedTab = context.pages()[0]
    await restartedTab.goto(baseURL)
    const restartedCdp = await context.newCDPSession(restartedTab)
    popup = await popupSession(restartedCdp, restarted)
    await expect.poll(() => popup.evaluate('document.querySelector("#pair").hidden')).toBe(false)
  } finally {
    await context?.close()
    await rm(folder, { recursive: true, force: true })
  }
})
