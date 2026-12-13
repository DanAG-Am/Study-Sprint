# StudySprint

**Turn your notes into a quiz.**

StudySprint turns class notes into a short multiple-choice practice session. After every answer, it shows the explanation and the exact passage that supports it, so learners can check the source instead of relying on an unsupported AI claim.

Built as an individual submission concept for **SLAY HACKS 2026**.

## What it does

- Paste notes or import a TXT, Markdown, PDF, or DOCX file, and choose a 3- or 5-question sprint.
- Practice one question at a time, with clear correct/incorrect feedback.
- Rate your confidence before checking an answer; confident mistakes are flagged in the recap.
- See a confidence calibration breakdown and optionally save aggregate counts across quizzes in this browser.
- Use teach-back mode to write an explanation before seeing answer choices, then compare it with the source.
- In AI mode, check notes for possible contradictions with both source passages shown.
- Optionally schedule confident mistakes for reviews after 1, 3, and 7 days.
- See an exam readiness map grouping first-attempt results by cited topic.
- In AI mode, revisit each confident mistake: explain your reasoning, compare it with the original passage, answer a different AI-generated question, and see an honest learning receipt.
- See each supporting excerpt highlighted in a read-only copy of the notes submitted for that session.
- Review missed questions in a new round, see a map of passages cited by the original quiz, and print a study sheet of missed questions and evidence.
- Flip through flashcards made from terms and definitions in your notes.
- Choose definition, application, or mixed question styles in AI mode. Local demo mode supports definition questions.
- Use local demo mode without an API key, or enable AI generation with a server-side Gemini API key.
- No accounts, analytics, or server-side database. Browser study history is opt-in.

## Run locally

Requirements: Node.js 20 or newer.

```sh
npm install
npm start
```

Open [http://localhost:3000](http://localhost:3000). In local demo mode, choose **Use sample notes** and create a quiz. The local question generator is deterministic and designed for definition-style notes; it does not call an AI provider.

To import notes, select a `.txt`, `.md`, `.pdf`, or `.docx` file (up to 5 MB). The browser extracts its text and replaces the text box contents; review and edit the result before creating a session. Extracted notes must fit the 20,000-character limit. For longer PDFs, the first pages that fit are imported and you can choose another page range; a single page over the limit must be copied in smaller sections. Only selectable PDF text is imported, not text in images. PDF text order and formatting may differ from the original; scanned/image-only PDFs and password-protected files cannot be imported. Files are processed in the browser, not uploaded; in AI mode the extracted notes are sent to Gemini when you request AI features.

Run the automated tests with:

```sh
npm test
```

## Enable AI generation (optional)

The app uses the Gemini API from the server. The API key is never sent to the browser. Get a key from [Google AI Studio](https://aistudio.google.com/apikey).

```sh
cp .env.example .env
```

Set `GEMINI_API_KEY` and, optionally, `GEMINI_MODEL` in your environment, then start the server. Node does not load `.env` files automatically; export the variables in your shell or use your preferred local environment manager.

```sh
export GEMINI_API_KEY="your-key"
export GEMINI_MODEL="gemini-3.1-flash-lite"
npm start
```

The status indicator changes to **AI-powered** when a key is configured. The default model has a [free tier](https://ai.google.dev/gemini-api/docs/pricing) subject to availability and rate limits; paid plans or other models may incur charges. Check your Google AI Studio project and current pricing before use. Google may use free-tier content to improve its products: do not submit sensitive notes. Scheduled reviews save source excerpts locally only when you choose to schedule them.

Keep all keys in server-side environment variables and never commit them.

## Grounding and limitations

AI output is treated as untrusted. The app requests a structured response and accepts one or more well-formed questions or flashcards, up to the requested count. Questions need distinct options and an answer matching one option. For AI generation, the server splits the notes into numbered passages, asks the model to select a supporting passage, and attaches the original passage itself; it rejects invalid passage references. Answers and flashcard definitions may be paraphrased, so check that they actually follow from the citation. Invalid output is retried once with the provider, then rejected if it still fails; it is not silently replaced with demo content. A retry sends the notes to the provider again and may consume additional quota.

This evidence check improves traceability but does not prove that an explanation, comparison, or scenario is correct or that a quoted passage fully supports every interpretation. Review generated material against your original notes. For a confident mistake, AI receives the original question, selected answer, source passage, and your written reasoning; it generates a comparison and a new question. Validation requires a source quote, the original correct answer, and a differently worded question, but cannot prove the new question tests the same concept in a genuinely different way. If the provider cannot produce a supported retest, the app shows an error rather than repeating the original question. In local demo mode, AI comparison and retesting are unavailable, but the original review round still works. Local generation only extracts simple definition-style sentences and may not work well with every note format. A request for five items may return fewer when fewer usable definitions are available.

The contradiction finder sends the current notes to the AI provider and verifies that both excerpts appear in them. A reported pair may not actually conflict, and no results do not prove consistency. Teach-back asks for a written explanation before showing choices; it is not graded or sent to AI. The readiness map groups results by an extracted or AI-supplied topic quoted in the evidence; if none is available, it groups by source passage. It shows first-attempt results, not a prediction of exam performance. Confidence calibration is descriptive and may be misleading with few answers.

The coverage map highlights the first occurrence of each passage quoted by the original quiz. Unhighlighted text was not cited; this is not a measure of mastery or of all the concepts the questions might touch. The print sheet contains the original round's missed questions even after a review round. Learning receipts and unsaved results are lost on refresh.

By default, the app does not save notes or results. **Save confidence totals** stores only aggregate first-attempt counts in browser local storage. **Schedule confident mistakes** stores the missed questions, options, answers, and source excerpts locally. Reviews become available when the app is opened after 1 day, then 3 days and 7 days after correct reviews; an incorrect review resets to 1 day. Dates use the device clock. There are no background reminders or notifications. Remove an individual review or use **Delete saved study data** to clear both features. Browser data is not encrypted by the app and is available to other users of the same browser profile. In AI mode, notes and reasoning are sent to the configured AI provider. The project includes no server-side database, user accounts, or telemetry. The browser requests fonts from Google Fonts; system font fallbacks are available if those requests fail.

## Judge walkthrough

1. Start the server with `npm start` and open [http://localhost:3000](http://localhost:3000).
2. Select **Use sample notes**, choose a quiz length, then click **Create quiz**.
3. Choose an answer and confidence level, then use **Check answer** to see feedback and the highlighted source passage.
4. Finish the quiz to see your score, coverage map, review round, and printable study sheet.
5. Select **Flashcards** under study activity and create a set; flip a card to see its definition and evidence.
6. To try application or mixed questions, configure a server-side API key and restart; the UI will identify AI mode.
7. In AI mode, answer a question incorrectly with **Very sure** confidence. From the recap, select **Revisit confident mistakes**, explain your reasoning, and complete the new question to see a learning receipt.
8. Use **Teach-back quiz** to explain an answer before revealing choices. After a quiz, review the confidence and topic maps, optionally save confidence totals or schedule a confident mistake, then inspect **Study history**.
9. In AI mode, use **Find possible conflicts** to review pairs of potentially conflicting passages in the current notes.

The included sample notes cover five study strategies and work in local demo mode without setup.

## Responsible-use choices

- Questions are bounded to learner-provided notes; no web search or outside knowledge is used.
- Each displayed question must have a verbatim source excerpt.
- The UI identifies whether the session uses local demo or external AI.
- No user accounts, server-side database, or analytics are included; browser storage is opt-in.
- Generated study material is presented as a practice aid, not as authoritative instruction.
