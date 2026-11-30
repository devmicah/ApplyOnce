# ApplyOnce: Chrome Web Store submission kit

Upload file: `dist/applyonce-1.1.0.zip`

Everything below goes into the Chrome Web Store Developer Dashboard. Copy each block into the field it's named after.

---

## Store listing tab

**Name:** ApplyOnce

**Summary** (132 characters max; this is the manifest description):
> Autofills the repetitive parts of job applications, attaches your resume, and learns new answers each time you submit.

**Category:** Productivity → Workflow & Planning

**Language:** English (United States)

**Description:**

> Stop answering the same application questions over and over.
>
> ApplyOnce fills in the repetitive parts of job applications: your name, contact details, work authorization, sponsorship, demographic questions, work history, education. You spend your time on the questions that actually matter.
>
> HOW IT WORKS
> • Open an application and click Fill this page.
> • ApplyOnce fills every question it already knows, attaches your resume, and outlines each answer so you can see what it did.
> • Answer anything new yourself and submit. ApplyOnce remembers those answers for next time.
>
> IT GETS SMARTER EVERY APPLICATION
> • Recognizes the same question in different wording. "Are you legally authorized to work in the U.S.?" and "Can you legally work in the United States?" get the same answer.
> • Works answers out from context. Asked "Have you ever worked at [company]?", it checks your work history. Asked for your phone's country code, it reads it from your number.
> • Reads your resume to fill work experience, education, degree, GPA, and years of experience.
>
> FIND YOUR WAY IN
> • On a LinkedIn job posting, click Find connections to see who you already know at the company, who can introduce you to someone there, the hiring team, and its recruiters, with photos, job titles, and mutual connections.
>
> WORKS WHERE YOU APPLY
> Greenhouse, Lever, Ashby, Workday, SmartRecruiters, iCIMS, and most other application forms, including custom dropdowns and resume uploads.
>
> PRIVATE BY DESIGN
> • Everything stays on your computer. Your answers, profile, and resume are stored in Chrome on this device and never sent anywhere. No account, no servers, no tracking.
> • It never fills passwords, Social Security numbers, or payment details.
> • It never ticks consent checkboxes or submits a form for you.
> • It never saves company-specific essays like "Why do you want to work here?"
> • See, edit, export, or delete everything from the Manage answers page.
>
> AFTER YOU FILL, THE POPUP SHOWS
> ● how many answers were filled directly
> ◌ how many were worked out from context (outlined so you can check them)
> ○ how many questions are left for you, with a button that jumps to the first one

**Graphics** (all in `store-assets/`; upload in this order):

| Asset | File |
|---|---|
| Store icon, 128×128 | `applyonce/icons/128.png` |
| Screenshot 1, 1280×800 | `store-assets/screenshot-1-fill.png`: one click, three dots, outlines |
| Screenshot 2, 1280×800 | `store-assets/screenshot-2-wording.png`: same question, any wording |
| Screenshot 3, 1280×800 | `store-assets/screenshot-3-resume.png`: resume fills whole sections |
| Screenshot 4, 1280×800 | `store-assets/screenshot-4-private.png`: everything stays on your computer |
| Small promo tile, 440×280 | `store-assets/promo-tile-440x280.png` |

The images use a fictional applicant (Jordan Rivera) and company. To change one, edit its page in `store-assets/src/` and re-capture it with headless Chrome at the same size.

---|---|---|
| Store icon | 128×128 PNG | Already made: `applyonce/icons/128.png` |
| Screenshots | 1280×800 (or 640×400), 1 to 5 | Suggested: the popup after a fill with the three dots, a form with blue and amber outlines, the Manage answers page, the resume details |
| Small promo tile | 440×280 PNG | The logo mark plus "ApplyOnce: fill it once" on the carbon-blue background |

---

## Privacy practices tab

**Single purpose:**
> ApplyOnce helps people fill out job application forms by reusing answers they have given before and details from their resume.

**Permission justifications:**

| Permission | Justification |
|---|---|
| `storage` | Saves the user's answers, profile, resume, and settings locally in Chrome so they can be reused on future applications. |
| `unlimitedStorage` | The user's resume file (PDF or Word, up to 5 MB) is stored locally so it can be attached to applications. That can go over the default local storage quota. |
| `scripting` | When the user clicks "Fill this page", the extension injects its form-filling script into the current tab. Nothing is injected into application pages until the user clicks. |
| Host permission `<all_urls>` | Job applications are hosted on thousands of different domains (company career sites, Greenhouse, Lever, Workday, Ashby, iCIMS and others). They're often embedded in iframes from a different domain than the page, so the extension needs access to fill a form wherever the user is applying. It only runs on a page after the user clicks "Fill this page" there. The one exception is linkedin.com, where a content script adds a "Find connections" button to job postings. When the user clicks it, the extension runs a few LinkedIn people searches as the signed-in user and shows the results. Results are held in memory for up to 10 minutes and never stored or transmitted. |

**Remote code:** No. I do not use remote code. (All JavaScript ships in the package; there is no eval and no external scripts.)

**Data usage.** The form asks what user data the extension handles. ApplyOnce handles, and stores *locally only*:
- ☑ Personally identifiable information (name, email, phone, address)
- ☑ Location (city, state, country the user enters)
- ☑ Personal communications? **No**
- ☑ Website content: the questions on application forms are read to match answers, and LinkedIn search results (names, photos, job titles, mutual connections) are read to show people at the company when the user clicks Find connections. None of it is stored or sent. **Check this one.**
- Health, financial/payment, authentication, web history, and user activity: **No**

Certify all three:
- ☑ I do not sell or transfer user data to third parties, outside of the approved use cases
- ☑ I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- ☑ I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:** the public URL where you post `PRIVACY.md` (see below).

---

## Distribution tab

- Visibility: **Public**, or **Unlisted** if you want to share a link with friends first.
- Regions: All regions.
- Pricing: Free.
