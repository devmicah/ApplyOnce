# ApplyOnce

A Chrome extension that fills the repetitive parts of job applications, attaches your resume, and learns your answers so you only type them once. Everything stays on your computer.

![ApplyOnce filling an application](store-assets/screenshot-1-fill.png)

- Fills profile details, work authorization, sponsorship, demographic and work-history questions.
- Recognizes the same question in different wording, and works answers out from context, like your phone's country code or whether you've worked at the company you're applying to.
- Reads your resume (PDF or Word) on your computer to fill work experience and education sections.
- Finds people to reach out to about a role: the hiring team on a LinkedIn posting, your connections and fellow alumni at the company, and its recruiters, plus a short opener to send.
- Works on Greenhouse, Lever, Ashby, Workday, SmartRecruiters, iCIMS and most other forms.
- No servers, accounts or tracking. See [PRIVACY.md](PRIVACY.md).

## Install from source

1. Download or clone this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the `applyonce` folder.

Full usage and how it works: [applyonce/README.md](applyonce/README.md).

## Repository layout

| Path | What's there |
|---|---|
| `applyonce/` | The extension itself |
| `applyonce/test/` | Test forms that copy each portal's fields, sample resumes (fictional), and checks you can run with Node |
| `store-assets/` | Chrome Web Store screenshots and promo tile, plus the pages used to make them |
| `STORE_LISTING.md` | Chrome Web Store listing text and permission reasons |
| `PRIVACY.md` | Privacy policy |

## Build the Web Store package

```bash
mkdir -p dist && cd applyonce && zip -rq -X ../dist/applyonce-$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])").zip . -x 'test/*' 'README.md' '*.DS_Store'
```

## License

[MIT](LICENSE). You're free to use, change and share this code, as long as the copyright notice comes along.
