# AfterMath — 3-minute demo script

**Before you present** (about 5 minutes)

```bash
npm run dev            # http://localhost:3000
```

1. Create an account and drag the 12 files from `samples/novapay/` onto **My Files**. The upload tray shows each file being indexed by Gemini.
2. Select the source files and use **New → Create with AI** twice:
   - **Slide deck → Board update**, with sources Pricing Policy, Financial Projections and Investor Pitch, and policy *Review changes*;
   - **Document → Investor update**, with the same sources;
   - **AI image → Website hero**, with sources Pricing Policy and Investor Pitch.

   Each takes about 20–40 s.
3. On **Team**, add a member (e.g. *Mo, Marketing*) and tag them on the AI image (open it, then **Tag people**). Sign in as them in a private window so you can show their bell.
4. Optional: run **Optimization → Run benchmark** so you have real measured numbers.

---

### 0:00 — The problem (20 s)
> "Teams and AI agents write reports, decks and proposals from source documents. When a source changes, every derived artifact is quietly wrong. Today you either regenerate everything or miss things. AfterMath is cloud storage that knows what depends on what."

Show **My Files**: the uploaded files, plus the AI-generated deck and report marked ✦ *In sync*.

### 0:20 — The AI deck (30 s)
Open the deck. Click through a few slides:
- the headline metrics slide;
- the revenue chart slide;
- **Present**.

Open **Provenance**.
> "Every number on these slides, including the chart data, is bound to the fact it came from. Gemini wrote the deck, but it was never allowed to type a number itself."

### 0:50 — Change one fact (25 s)
Open **Pricing Policy → Edit**, change ₹499 to ₹699 and click **Save**. The banner reads: *1 AI-generated deck and 1 report depend on this file — AfterMath is updating them.* Click **Watch the update**.

### 1:15 — What the agent does (40 s)
In the execution monitor:
- **Trace:** reverse-dependency traversal across the files; unrelated files (Hiring, Privacy) are untouched.
- **Patch:** metric tiles, bullets and **chart data** are updated deterministically with no model call. Annual revenue goes from ₹5,988,000 to ₹8,388,000 through the formula chain.
- **Gemini, only where language matters:** it confirms a summary is still accurate, and proposes a truthful fix for the slide whose "below ₹500" claim has become false. That fix is not marked safe, so it waits for you.

### 1:55 — Review and commit (25 s)
Open the review. Show one red/green diff and the checks: no unsupported numbers, chart JSON still valid, unrelated content preserved. Click **Approve all safe**, approve the claim fix, then **Apply**.

### 2:20 — The result (25 s)
Back on the deck, the chart bar now shows ₹8,388,000. Click **Download .pptx** and open it in PowerPoint or Keynote: the native chart and the text carry the new numbers, and the speaker notes are intact.
> "Change once. Update everywhere — including the deck you were about to send."

### 2:45 — Control (15 s)
Show the policy switch on the deck:
- **Auto-update** applies safe changes itself.
- **Freeze** never edits a deck you've already sent; it's marked *Outdated*, with **Create updated version**.

Open the AI image: the price badge already reads ₹699/month, and the picture was not repainted. Switch to the marketing member's window: the bell shows *Website hero image was updated — Because Pricing Policy changed (₹499 → ₹699)*, which stays unread until they mark it read. If the image is published as a **Live link**, the website copy is already up to date.

Close with **Roll back** on the run, which restores every file as new versions.

---

### Backup talking points
- **Isolation:** each account's files are private; another account gets a 404.
- **Cost:** the Optimization page compares measured tokens, latency and accuracy against a baseline that reads the whole workspace.
- **Re-run:** running the same change again makes 0 Gemini calls (already synchronised, or served from the validated cache).
