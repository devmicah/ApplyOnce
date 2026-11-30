# ApplyOnce

ApplyOnce fills the repetitive parts of job applications and attaches your resume, so you can spend your time on the questions that matter.

## Install (2 minutes)

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select this `applyonce` folder.
4. Pin ApplyOnce from the puzzle-piece menu.
5. Open **Manage answers** (the gear in the popup) and **upload your resume**. Filling in the profile there is optional.

After you change any files here, click the ↻ reload icon on the ApplyOnce card in `chrome://extensions`.

## Use

1. Open an application form and click the ApplyOnce icon (or press **Alt+Shift+F**).
2. Click **Fill this page**. Dropdowns take a moment, because ApplyOnce opens each one the way a person would.
   - **Solid blue** outline: filled directly from your answers, profile, or resume.
   - **Dashed amber** outline: worked out from context (another wording of the question, your phone number, the company you're applying to, a close match). Check it.
3. The popup shows three dots:
   - **● Filled directly**
   - **◌ From context**, the dashed ones worth a glance.
   - **○ Left for you**. If the form marks required questions with \* or ✱, only those count.

   **Go to the first question left** scrolls to it and puts your cursor there. Close and reopen the popup any time: the tally is kept for the tab, and the "left" count updates as you answer.
4. Answer the remaining questions yourself and submit as usual. When you click Submit, Next, Continue, or Apply, ApplyOnce remembers your answers, so next time those questions fill themselves.

On multi-page applications (Workday, iCIMS), click **Fill this page** on each page.

Along the bottom of the popup: the **Remember my answers** switch, then three small buttons. **Save** stores this page's answers now, without submitting. The **gear** opens Manage answers. **Info** explains where your data lives and how remembering works.

## Supported application portals

The portals below were chosen because they consistently rank near the top of ATS (applicant tracking system) market-share studies, plus Ashby, which is popular with startups.

| Portal | What's special about it | How it was tested |
|---|---|---|
| **Greenhouse** | React-Select dropdowns that open only on a full click, a phone-country picker with a hidden option list, and Google-backed city search | Live form (job-boards.greenhouse.io): fields, dropdowns, and city search. Plus a full mock. |
| **Lever** | Mostly standard HTML; region-specific surveys stay hidden | Live form (jobs.lever.co): field structure. Plus a full mock. |
| **Ashby** | Yes/No toggle buttons, async location search, and an "Autofill from resume" box that must be skipped | Live form (jobs.ashbyhq.com): widgets and location search. Plus a full mock. |
| **SmartRecruiters** | Every field inside shadow DOM, plus an "Easy Apply" upload box that must be skipped | Live form (jobs.smartrecruiters.com): field and upload structure. Plus a full mock. |
| **Workday** | Listbox-button dropdowns ("Select One") with option menus rendered at the page root, a hidden resume input, and "Given Name(s)" wording | Mock only. Workday needs an account before the form appears. |
| **iCIMS** | Forms inside iframes, with select2-style dropdowns hiding the real `<select>` | Mock only. Requires an email or sign-in first. |

Most other sites with standard HTML forms or ARIA dropdowns also work, for example Taleo, SuccessFactors, BambooHR, and JazzHR. None of those have been tested yet.

## Your resume answers questions

When you upload your resume, ApplyOnce reads it on this computer. Nothing is uploaded anywhere, and no AI service is involved. It pulls out:

- **Contact details** (name, email, phone, LinkedIn, GitHub, website, location). These fill any empty profile fields; anything you've typed yourself always wins.
- **Work experience:** title, company, location, start and end dates, "current job", and description bullets.
- **Education:** school, degree, degree level, field of study, dates, and GPA.
- **Skills.**

The **Manage answers** page then shows a **From your resume** section. Check it once and fix anything that was misread. Resume layouts vary a lot, and your edits are what get used. **Re-read resume** re-reads the file and replaces your edits.

What it fills from your resume:

| Question | Answer used |
|---|---|
| Work Experience entries (Workday, Greenhouse, iCIMS…) | One job per entry: title, company, location, "I currently work here", From/To dates (in whatever format the field wants: MM/YYYY, separate month and year, a month dropdown, or a date picker), and description |
| Education entries | One school per entry: school, degree, field of study, dates, GPA |
| "Add" buttons for those sections (Workday) | Clicked once per job or school, up to 6, so every entry gets filled |
| Current company / Current title | Your current (or most recent) job |
| School, Degree, Major / Discipline, GPA, Graduation date | Your most recent school |
| Highest level of education | "Bachelor's", "Master's", and so on, matched to the form's options |
| Years of experience | Calculated from your job dates, with overlaps merged and internships excluded. Matches ranges like "6–9 years". Dashed outline. |
| Skills | Your skills list, comma-separated. Dashed outline. |

Supported files: PDF (from Word, Google Docs, Pages, Chrome, LaTeX…) and Word **.docx**. Old **.doc** files and scanned (image-only) PDFs can't be read. They'll still be attached to applications, and you can type your history on the Manage page instead.

## Same question, different wording

Answers are recognised by **meaning**, not just wording. ApplyOnce knows about 25 common application questions, each in many phrasings. Answer one once and every rewording fills too. For example, all of these get the same answer:

- Are you legally authorized to work in the U.S.?
- Can you legally work in the United States?
- Do you have the legal right to work in the USA?
- US work authorization

Questions it recognises: work authorization (U.S. or the job's country), visa sponsorship, U.S. citizenship, age 18+, U.S. government employment, how you heard about the job, relocation, working on-site, background checks, previously applied, security clearance, non-compete, relatives at the company, salary expectations, start date and notice period, English fluency, driver's license, and the EEO questions (gender, race, Hispanic/Latino, veteran, disability, pronouns).

It also combines answers you've already given:
- "Authorized to work in the U.S. **without needing sponsorship**?" comes from your work-authorization and sponsorship answers.
- If you're a U.S. citizen, work authorization is **Yes** and sponsorship is **No**.

Combined answers are flagged with a dashed outline. Questions phrased in the negative ("Are you **NOT** authorized…") are never guessed. Run `node test/intents.mjs` to see 32 sample wordings checked.

## Answers worked out from context

| Question | How it's answered |
|---|---|
| Have you ever worked at **XPENG** / for **us** / a current or former employee of **X**? | ApplyOnce reads the company name from the question, or from the job page when it says "us", "here" or "this company". It answers **Yes** if that company (or a known alias: Facebook/Meta, Google/Alphabet, AWS/Amazon…) is in your work history and **No** otherwise. It only does this once your work history is loaded, and it never borrows your answer about a different company. |
| Phone country code; a "Country" picker next to the phone field | Worked out from your phone number. A 10-digit number is +1, United States (Canada if your location is Canadian), and +44, +91 and the like are recognised. Text boxes get "+1". |
| Country / State of residence | Worked out from your location ("Rochester, MN" → United States, Minnesota) or your phone number. |
| Area code, phone device type | From your phone number; device type is "Mobile" (dashed outline). |
| Are you currently employed? / currently a student? | From your resume: a job marked current, or a graduation date in the future. Dashed outline. |
| Highest level of education **completed** | Your highest *finished* degree. A degree you're still working toward doesn't count, and the answer gets a dashed outline when one is in progress. |
| Are you 18 or older? | **Yes** if you've finished college or have 2+ years of college, or 6+ years of work history. Dashed outline. |
| Do you have experience with **React and TypeScript**? | **Yes** only when every item is in your skills or job descriptions. It never answers "No" just because something is missing. |

## Resume upload

- Upload once on the **Manage answers** page. PDF or Word, up to 5 MB.
- On **Fill**, ApplyOnce finds the field asking for a "Resume / CV" and attaches the file.
  - It skips cover-letter, transcript, portfolio, and photo fields.
  - It skips "Autofill from resume", "Easy Apply", and "Apply with Indeed" importers.
  - When a page has only one upload field and it isn't labelled, it still attaches and gives it a dashed outline.
- If you haven't uploaded a resume yet, the first one you attach to a form and submit is saved. ApplyOnce never silently replaces a saved resume.

## Dropdown support

| Kind | Examples | How it's filled |
|---|---|---|
| Native `<select>` | Lever, iCIMS, Taleo | Picks the matching option |
| Enhanced `<select>` (select2, chosen) | iCIMS | Sets the hidden select |
| Searchable comboboxes | Greenhouse, Ashby, SmartRecruiters | Opens the menu and clicks a match. If none shows, it types your answer to search, waits for results, and picks the best one. |
| Listbox buttons | Workday | Clicks the button, then clicks the matching option |
| Toggle buttons | Ashby Yes/No | Clicks the matching button |

Options match with some flexibility:
- "Yes" matches "Yes, I am authorized".
- "United States" matches "United States of America" and "United States +1".
- "San Francisco, CA" matches "San Francisco, California, United States". This kind of match is flagged with a dashed outline.

If nothing matches, the menu is closed and the field is left empty.

## Safety

- **Local only.** Profile, answers, and resume live in `chrome.storage.local` on this computer. Nothing is sent anywhere, and no Google sync is used.
- **Opt-in per page.** The script runs only on pages where you clicked the extension.
- **Never overwrites** anything you've typed, selected, or uploaded, even if you click Fill twice.
- **Never submits** a form for you.
- **Never stores or fills:** passwords, SSNs, card/bank numbers, ID numbers, or one-time codes.
- **Never ticks consent boxes** ("I agree", "I certify", privacy policy).
- **Never remembers** company-specific essays ("Why do you want to work at…"), answers over 300 characters, or date/signature fields.
- **Skips ambiguous fields.** If the same question appears twice on a page (such as "Company" in each job-history block), it's neither learned nor filled.

## Find connections

The best way into a company is through someone you know. On a LinkedIn job posting, ApplyOnce adds a **Find connections** button under **Apply**. On any other job page, click the **people icon** in the popup. It opens a LinkedIn tab and shows the panel there.

When you click, ApplyOnce runs a few LinkedIn people searches in the background, signed in as you, and lists the people it finds, best way in first:

1. **People you already know:** your 1st-degree connections at the company. Ask them for a referral.
2. **The hiring team:** whoever posted the job, and the team LinkedIn shows on the posting.
3. **Warm intros:** 2nd-degree people at the company, with the connection who can introduce you ("Priya Natarajan can introduce you").
4. **Recruiters** (university recruiters for early-career roles) and **alumni** of the school on your resume.

Each person shows their photo, job title, how they relate to the company and to you, and the one thing worth knowing. Names link to their profiles.

It runs four LinkedIn page loads per click, two at a time, and only when you click. Results stay in the tab's memory for 10 minutes so reopening the panel is instant. Nothing is saved or sent anywhere. LinkedIn's terms don't allow automated access, so keep it to the jobs you're actually applying for. You can hide the LinkedIn button from **Manage answers → Connections**.

## Known limits

- **Workday's "How did you hear about us?" picker** has categories and a search box. It isn't filled yet.
- **Workday date fields** are split into month, day, and year boxes. They aren't filled yet.
- **Repeating sections other than work history and education** (references, websites) are skipped on purpose.
- **Two-column resume layouts** can mix up reading order. Check the **From your resume** section after uploading.
- **LinkedIn changes its page layout often.** If the button can't find the Apply button, it floats in the bottom-right corner instead. If the searches stop returning people after a LinkedIn update, **See all on LinkedIn** in the panel still opens the company's people.
- **A site's own resume parser** (Lever, Ashby) may fill some fields itself after your resume is attached. ApplyOnce never overwrites those.

## Files

| File | Purpose |
|---|---|
| `manifest.json` | Chrome extension config (Manifest V3) |
| `fields.js` | Shared rules: profile fields, sensitive/consent/essay filters, text normalization |
| `content.js` | Finds questions, matches, fills fields, opens dropdowns, attaches the resume, learns (injected on click) |
| `background.js` | Saves learned answers one at a time, so frames can't overwrite each other, and reads a new resume when you upload it |
| `smarts.js` | Matching by meaning (the intent list) and context answers: company questions, phone country, residence, status, skills |
| `resume.js` | Resume reader: pulls the text out of PDF and Word files (no libraries) and works out contact details, jobs, schools, and skills |
| `test/resumes/`, `test/parse-resume.mjs` | Sample resumes. Run `node test/parse-resume.mjs test/resumes/a-chrome.pdf` to see what's read from any file, including your own. |
| `test/context.html`, `test/intents.mjs` | Context and paraphrase tests (fictional applicant applying to XPENG), plus the wording checker |
| `test/manage.html`, `test/portals.html#workday-experience`, `#greenhouse-resume` | Manage page harness, plus Work Experience and Education mocks |
| `connect.js` | Find connections: reads the posting, runs LinkedIn people searches in hidden frames, and ranks who you know. Runs on linkedin.com |
| `test/linkedin.html`, `test/li-mock.html` | A mock LinkedIn posting with a hiring team, and mock LinkedIn search results (fictional people) |
| `popup.*` | The toolbar popup |
| `options.*` | Manage answers page: resume, profile, learned answers, backup |
| `test/form-a.html`, `test/form-b.html` | Learning, paraphrase, and safety tests |
| `test/portals.html#greenhouse` (also `#workday`, `#ashby`, `#smartrecruiters`, `#lever`, `#icims`) | Mocks of each portal's widgets and quirks |

To run the tests, serve the folder (`python3 -m http.server -d applyonce 8765`) and open a test page. A stand-in for Chrome's storage lets the real scripts run there without installing the extension.
