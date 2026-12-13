const SAMPLE_NOTES = [
  "Active recall is a study technique where learners retrieve information from memory without looking at the material.",
  "Spaced repetition is a learning strategy that reviews information at increasing intervals over time.",
  "Interleaving is the practice of switching between different topics or problem types during one study session.",
  "Working memory is the limited-capacity system that temporarily holds and manipulates information for current tasks.",
  "The testing effect is the finding that retrieving information through tests can improve long-term retention more than restudying."
].join("\n");

const notesInput = document.querySelector("#notes");
const notesFile = document.querySelector("#notes-file");
const uploadStatus = document.querySelector("#upload-status");
const pdfPages = document.querySelector("#pdf-pages");
const pdfStartPage = document.querySelector("#pdf-start-page");
const pdfEndPage = document.querySelector("#pdf-end-page");
const pdfImportPages = document.querySelector("#pdf-import-pages");
const countSelect = document.querySelector("#question-count");
const activitySelect = document.querySelector("#activity");
const styleSelect = document.querySelector("#question-style");
const styleControl = document.querySelector("#style-control");
const styleNote = document.querySelector("#style-note");
const generateButton = document.querySelector("#generate-button");
const sampleButton = document.querySelector("#sample-button");
const characterCount = document.querySelector("#character-count");
const minimumNote = document.querySelector("#minimum-note");
const formError = document.querySelector("#form-error");
const modeLabel = document.querySelector("#mode-label");
const privacyNote = document.querySelector("#privacy-note");
const quizView = document.querySelector("#quiz-view");
const resultsView = document.querySelector("#results-view");
const emptyState = document.querySelector("#empty-state");
const sourcePanel = document.querySelector("#source-panel");
const sourceLabel = document.querySelector("#source-label");
const sourceDescription = document.querySelector("#source-description");
const sourceText = document.querySelector("#source-text");
const printSheet = document.querySelector("#print-sheet");
const conflictButton = document.querySelector("#conflict-button");
const conflictResults = document.querySelector("#conflict-results");
const savedStatus = document.querySelector("#saved-status");
const calibrationHistory = document.querySelector("#calibration-history");
const scheduledReviews = document.querySelector("#scheduled-reviews");
const clearHistory = document.querySelector("#clear-history");
const HISTORY_KEY = "studysprint-study-history-v1";
const DAY = 24 * 60 * 60 * 1000;

let appMode = null;
let isGenerating = false;
let sessionNotes = "";
let questions = [];
let originalQuestions = [];
let cards = [];
let currentIndex = 0;
let selectedOption = null;
let confidence = null;
let isAnswered = false;
let isFlipped = false;
let isReviewRound = false;
let answers = [];
let firstRoundAnswers = [];
let repairReceipts = [];
let sessionVersion = 0;
let repairBusy = false;
let isTeachback = false;
let teachbackText = "";
let teachbackRevealed = false;
let savedCalibration = false;
let savedSchedule = false;
let delayedReviewId = null;
let conflictBusy = false;
let conflictVersion = 0;
let importVersion = 0;
let isImporting = false;
let pdfFile = null;
let pdfPageCount = 0;

function updateInputState() {
  const length = notesInput.value.trim().length;
  const isCards = activitySelect.value === "cards";
  const teachback = activitySelect.value === "teachback";
  characterCount.textContent = `${notesInput.value.length.toLocaleString()} / 20,000 characters`;
  minimumNote.textContent = length < 120
    ? `Add ${120 - length} more characters to make a study session.`
    : "Your notes are ready.";
  styleControl.hidden = isCards;
  styleNote.hidden = isCards;
  if (!isCards) {
    styleNote.textContent = appMode === "local"
      ? "Local demo supports definition questions. Application and mixed questions require AI mode."
      : appMode === "ai" ? "Application questions use scenarios based on your notes." : "Checking available question styles…";
  }
  for (const option of styleSelect.options) {
    if (option.value !== "definition") option.disabled = appMode !== "ai";
  }
  if (appMode !== "ai") styleSelect.value = "definition";
  generateButton.disabled = length < 120 || !appMode || isGenerating || isImporting;
  conflictButton.disabled = length < 120 || appMode !== "ai" || conflictBusy || isImporting;
  pdfImportPages.disabled = isImporting;
  if (!isGenerating) {
    generateButton.innerHTML = `${isCards ? "Create cards" : teachback ? "Create teach-back" : "Create quiz"} <span aria-hidden="true">↗</span>`;
  }
}

function loadMammoth() {
  if (window.mammoth) return Promise.resolve(window.mammoth);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/vendor/mammoth.js";
    script.onload = () => resolve(window.mammoth);
    script.onerror = () => reject(new Error("Could not load the Word file reader. Restart the server and try again."));
    document.head.appendChild(script);
  });
}

async function extractPdfPages(pdf, startPage, endPage, allowPartial) {
  let text = "";
  let lastPage = startPage - 1;
  for (let pageNumber = startPage; pageNumber <= endPage; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const pageText = content.items.map((item) => (item.str || "") + (item.hasEOL ? "\n" : "")).join("").trim();
    const combined = text && pageText ? `${text}\n${pageText}` : text || pageText;
    if (combined.length > 20_000) {
      if (allowPartial && text) break;
      throw new RangeError("The selected PDF pages exceed 20,000 characters. Choose a smaller page range or copy part of the text.");
    }
    text = combined;
    lastPage = pageNumber;
  }
  return { text, lastPage };
}

async function extractFileText(file, extension, range) {
  if (extension === "txt" || extension === "md") {
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()) };
    } catch {
      throw new Error("Could not read this text file as UTF-8.");
    }
  }
  if (extension === "docx") {
    const mammoth = await loadMammoth();
    try {
      return { text: (await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })).value };
    } catch {
      throw new Error("Could not read this Word file. Check that it is a valid, unprotected DOCX.");
    }
  }
  const pdfjs = await import("/vendor/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdf.worker.mjs";
  const loadingTask = pdfjs.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false });
  let totalPages = 0;
  try {
    const pdf = await loadingTask.promise;
    totalPages = pdf.numPages;
    const startPage = range?.start || 1;
    const endPage = range?.end || pdf.numPages;
    if (startPage > endPage || endPage > pdf.numPages) {
      throw new RangeError(`Choose a valid page range between 1 and ${pdf.numPages}.`);
    }
    const result = await extractPdfPages(pdf, startPage, endPage, !range);
    return { ...result, startPage, totalPages: pdf.numPages };
  } catch (error) {
    if (error instanceof RangeError) {
      error.totalPages = totalPages;
      throw error;
    }
    throw new Error("Could not read this PDF. Check that it is a valid, unprotected PDF.");
  } finally {
    await loadingTask.destroy();
  }
}

function showPdfPages(file, totalPages, startPage, endPage) {
  pdfFile = file;
  pdfPageCount = totalPages;
  pdfStartPage.value = startPage;
  pdfEndPage.value = endPage;
  pdfStartPage.max = pdfEndPage.max = totalPages;
  pdfPages.hidden = false;
}

async function importNotes(file, range = null) {
  const version = ++importVersion;
  const extension = file.name.split(".").pop().toLowerCase();
  isImporting = true;
  uploadStatus.textContent = "Reading file…";
  showError("");
  updateInputState();
  try {
    if (!["txt", "md", "pdf", "docx"].includes(extension)) {
      throw new Error("Choose a TXT, Markdown, PDF, or DOCX file.");
    }
    if (file.size > 5 * 1024 * 1024) throw new Error("Choose a file no larger than 5 MB.");
    const result = await extractFileText(file, extension, range);
    const text = result.text.trim();
    if (version !== importVersion) return;
    if (!text) throw new Error(extension === "pdf"
      ? "No text was found. Scanned PDFs need OCR before import."
      : "No text was found in this file.");
    if (text.length > 20_000) throw new Error("The extracted notes exceed 20,000 characters. Import a shorter file.");
    if (extension === "pdf") {
      showPdfPages(file, result.totalPages, result.startPage, result.lastPage);
    }
    notesInput.value = text;
    conflictVersion++;
    conflictResults.innerHTML = "";
    uploadStatus.textContent = extension === "pdf"
      ? `Imported pages ${result.startPage}–${result.lastPage} of ${result.totalPages} from ${file.name}.${result.lastPage < result.totalPages && !range ? " Remaining pages were not imported; choose another page range below." : ""} Only selectable text is included.`
      : `Imported ${file.name}. Review and edit the text below.`;
  } catch (error) {
    if (version === importVersion) {
      if (extension === "pdf" && error instanceof RangeError && error.totalPages) {
        showPdfPages(file, error.totalPages, range?.start || 1, range?.end || error.totalPages);
      }
      uploadStatus.textContent = "Import failed; your existing notes were kept.";
      showError(error.message || "Could not import this file.");
    }
  } finally {
    if (version === importVersion) {
      isImporting = false;
      updateInputState();
    }
  }
}

function cancelImport() {
  if (!isImporting) return;
  importVersion++;
  isImporting = false;
  uploadStatus.textContent = "Import canceled because the notes changed.";
}

function showError(message) {
  formError.textContent = message;
  formError.hidden = !message;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function setMode(status) {
  appMode = status.mode;
  if (status.mode === "ai") {
    modeLabel.textContent = `AI-powered · ${status.model}`;
    privacyNote.textContent = "AI mode sends your notes to your configured provider. Optional study history stays in this browser.";
  } else {
    modeLabel.textContent = "Local demo mode";
    privacyNote.textContent = "Local demo doesn’t send notes to an AI provider. Optional study history stays in this browser.";
  }
  updateInputState();
}

async function loadStatus() {
  try {
    const response = await fetch("/api/status");
    const status = await response.json();
    if (!response.ok || !["ai", "local"].includes(status.mode)) throw new Error("Study mode is unavailable.");
    setMode(status);
  } catch {
    modeLabel.textContent = "Connection unavailable";
    showError("Could not connect to StudySprint. Refresh the page or restart the local server.");
    generateButton.disabled = true;
  }
}

function showSource(excerpts, coverage = false) {
  const ranges = excerpts.map((excerpt) => {
    const start = sessionNotes.indexOf(excerpt);
    return start < 0 ? null : [start, start + excerpt.length];
  }).filter(Boolean).sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  let position = 0;
  let markup = "";
  for (const [start, end] of merged) {
    markup += escapeHtml(sessionNotes.slice(position, start));
    markup += `<mark>${escapeHtml(sessionNotes.slice(start, end))}</mark>`;
    position = end;
  }
  sourceText.innerHTML = markup + escapeHtml(sessionNotes.slice(position));
  sourceLabel.textContent = coverage ? "Coverage map" : "Source passage";
  sourceDescription.textContent = coverage
    ? "Highlighted text was quoted by the original quiz. Unhighlighted text wasn’t cited; this isn’t a measure of mastery. For repeated passages, the first match is shown."
    : "The highlighted passage is from the notes submitted for this session. For repeated passages, the first match is shown.";
  sourcePanel.hidden = false;
}

function emptyHistory() {
  return { version: 1, calibration: { low: { total: 0, correct: 0 }, medium: { total: 0, correct: 0 }, high: { total: 0, correct: 0 } }, reviews: [] };
}

function readHistory() {
  const raw = localStorage.getItem(HISTORY_KEY);
  if (!raw) return emptyHistory();
  const history = JSON.parse(raw);
  if (history.version !== 1 || !Array.isArray(history.reviews) ||
      !["low", "medium", "high"].every((key) => Number.isSafeInteger(history.calibration?.[key]?.total) &&
        Number.isSafeInteger(history.calibration[key].correct) && history.calibration[key].total >= 0 &&
        history.calibration[key].correct >= 0 && history.calibration[key].correct <= history.calibration[key].total)) {
    throw new Error("Saved study data is invalid. Delete it to start again.");
  }
  return history;
}

function writeHistory(history) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
}

function renderHistory(message = "") {
  savedStatus.textContent = message;
  calibrationHistory.innerHTML = "";
  scheduledReviews.innerHTML = "";
  try {
    const history = readHistory();
    const labels = { low: "Not sure", medium: "Somewhat sure", high: "Very sure" };
    const total = Object.values(history.calibration).reduce((sum, item) => sum + item.total, 0);
    if (total) {
      calibrationHistory.innerHTML = `<h4>Confidence calibration</h4><p>Saved first-attempt quiz answers only; small samples aren’t a measure of mastery.</p>
        <ul>${Object.entries(labels).map(([key, label]) => {
          const item = history.calibration[key];
          return `<li>${label}: ${item.total ? `${item.correct}/${item.total} correct (${Math.round(item.correct / item.total * 100)}%)` : "No answers yet"}</li>`;
        }).join("")}</ul>`;
    }
    if (history.reviews.length) {
      scheduledReviews.innerHTML = `<h4>Scheduled reviews</h4><p>Return after 1, 3, then 7 days; an incorrect answer is scheduled again in 1 day. Dates use this device’s clock.</p>
        ${history.reviews.map((item, index) => {
          if (!item || typeof item.id !== "string" || !Number.isFinite(item.due) ||
              !Number.isInteger(item.stage) || item.stage < 0 || item.stage > 2 ||
              typeof item.question?.question !== "string" || typeof item.question?.evidence !== "string" ||
              !Array.isArray(item.question?.options) || typeof item.question?.answer !== "string") {
            throw new Error("A saved review is invalid. Delete saved data to start again.");
          }
          const due = item.due <= Date.now();
          return `<article class="review-item"><h4>${escapeHtml(item.question.question)}</h4><p>${due ? "Ready to review" : `Due ${escapeHtml(new Date(item.due).toLocaleString())}`}</p>
            <button class="outline-button" type="button" data-review="${index}" ${due ? "" : "disabled"}>Review now</button>
            <button class="text-button" type="button" data-remove-review="${index}">Remove</button></article>`;
        }).join("")}`;
      scheduledReviews.querySelectorAll("[data-review]").forEach((button) => button.addEventListener("click", () => startDelayedReview(history.reviews[Number(button.dataset.review)])));
      scheduledReviews.querySelectorAll("[data-remove-review]").forEach((button) => button.addEventListener("click", () => {
        try {
          const latest = readHistory();
          latest.reviews = latest.reviews.filter((item) => item.id !== history.reviews[Number(button.dataset.removeReview)].id);
          writeHistory(latest);
          renderHistory("Review removed.");
        } catch (error) { renderHistory(`Could not remove review: ${error.message}`); }
      }));
    }
    clearHistory.hidden = !total && history.reviews.length === 0;
  } catch (error) {
    clearHistory.hidden = false;
    savedStatus.textContent = `Could not read saved study data: ${error.message}`;
  }
}

function startDelayedReview(item) {
  if (isGenerating) {
    renderHistory("Wait for the current request to finish before starting a review.");
    return;
  }
  if (!item?.question || typeof item.question.evidence !== "string" || item.due > Date.now()) {
    renderHistory("This review is not available yet.");
    return;
  }
  sessionVersion++;
  repairBusy = false;
  sessionNotes = item.question.evidence;
  questions = [item.question];
  originalQuestions = [...questions];
  currentIndex = 0;
  selectedOption = null;
  confidence = null;
  isAnswered = false;
  isTeachback = false;
  isReviewRound = true;
  delayedReviewId = item.id;
  answers = [];
  firstRoundAnswers = [];
  repairReceipts = [];
  savedCalibration = false;
  savedSchedule = false;
  sourcePanel.hidden = true;
  emptyState.hidden = true;
  resultsView.hidden = true;
  quizView.hidden = false;
  renderQuestion();
  quizView.querySelector(".question-title").focus();
}

function finishDelayedReview() {
  try {
    const history = readHistory();
    const item = history.reviews.find((review) => review.id === delayedReviewId);
    if (!item) throw new Error("This review was removed in another tab.");
    const correct = answers[0].correct;
    const stage = correct ? item.stage + 1 : 0;
    if (stage >= 3) history.reviews = history.reviews.filter((review) => review.id !== item.id);
    else {
      item.stage = stage;
      item.due = Date.now() + [1, 3, 7][stage] * DAY;
    }
    writeHistory(history);
    renderHistory(stage >= 3 ? "Review completed." : "Next review scheduled.");
  } catch (error) {
    renderHistory(`Could not update the scheduled review: ${error.message}`);
  }
  delayedReviewId = null;
}

function renderQuestion() {
  const question = questions[currentIndex];
  if (isTeachback && !teachbackRevealed) {
    quizView.innerHTML = `<div class="quiz-topline"><p class="step-label"><span>02</span> Teach-back</p>
      <span class="quiz-progress-label">Question ${currentIndex + 1} of ${questions.length}</span></div>
      <progress class="quiz-progress" aria-label="Quiz progress" value="${currentIndex + 1}" max="${questions.length}"></progress>
      <p class="question-label">Explain before seeing the choices</p>
      <h2 class="question-title" tabindex="-1">${escapeHtml(question.question)}</h2>
      <label class="repair-label" for="teachback-answer">Your explanation</label>
      <textarea id="teachback-answer" class="repair-input" maxlength="1500" placeholder="Explain what you remember…">${escapeHtml(teachbackText)}</textarea>
      <p class="repair-copy">Write at least 10 characters, then compare your explanation with the choices and source. Your explanation isn’t graded or sent to AI.</p>
      <p id="teachback-error" class="form-error" role="alert" hidden></p>
      <button class="secondary-button" id="reveal-choices" type="button">Reveal choices</button>`;
    quizView.querySelector("#reveal-choices").addEventListener("click", () => {
      teachbackText = quizView.querySelector("#teachback-answer").value.trim();
      if (teachbackText.length < 10) {
        const error = quizView.querySelector("#teachback-error");
        error.textContent = "Write at least 10 characters before revealing the choices.";
        error.hidden = false;
        return;
      }
      teachbackRevealed = true;
      renderQuestion();
      quizView.querySelector(".question-title").focus();
    });
    return;
  }
  const letters = ["A", "B", "C", "D"];
  const options = question.options.map((option, index) => {
    let stateClass = "";
    if (isAnswered && option === question.answer) stateClass = " correct";
    else if (isAnswered && option === selectedOption) stateClass = " incorrect";
    else if (!isAnswered && option === selectedOption) stateClass = " selected";
    return `<button class="option-button${stateClass}" type="button" data-option="${index}" aria-pressed="${option === selectedOption}" ${isAnswered ? "disabled" : ""}>
      <span class="option-key">${letters[index]}</span><span>${escapeHtml(option)}</span>
    </button>`;
  }).join("");
  const confidenceOptions = [
    ["low", "Not sure"],
    ["medium", "Somewhat sure"],
    ["high", "Very sure"]
  ].map(([value, label]) => `<button class="confidence-button${confidence === value ? " selected" : ""}" type="button" data-confidence="${value}" aria-pressed="${confidence === value}" ${isAnswered ? "disabled" : ""}>${label}</button>`).join("");
  const feedback = isAnswered
    ? `<div class="feedback${selectedOption === question.answer ? "" : " incorrect-feedback"}">
        <p class="feedback-heading">${selectedOption === question.answer ? "Correct." : confidence === "high" ? "Not quite. You were very sure — revisit this one." : "Not quite."}</p>
        <p class="feedback-copy">${escapeHtml(question.explanation)}</p>
        <div class="evidence">
          <p class="evidence-label">From your notes</p>
          <blockquote>“${escapeHtml(question.evidence)}”</blockquote>
          <a class="source-link" href="#source-panel">See highlighted passage ↗</a>
        </div>
      </div>`
    : "";

  quizView.innerHTML = `<div class="quiz-topline">
      <p class="step-label"><span>02</span> ${isReviewRound ? "Review round" : "Your quiz"}</p>
      <span class="quiz-progress-label">Question ${currentIndex + 1} of ${questions.length}</span>
    </div>
    <progress class="quiz-progress" aria-label="Quiz progress" value="${currentIndex + 1}" max="${questions.length}">${currentIndex + 1} of ${questions.length}</progress>
    <p class="question-label">Choose the best answer</p>
    <h2 class="question-title" tabindex="-1">${escapeHtml(question.question)}</h2>
    ${isTeachback ? `<div class="teachback-recall"><strong>Your explanation:</strong> ${escapeHtml(teachbackText)}</div>` : ""}
    <div class="option-list">${options}</div>
    <fieldset class="confidence-field"><legend>How sure are you?</legend><div class="confidence-options">${confidenceOptions}</div></fieldset>
    ${feedback}
    <div class="quiz-actions">
      <span class="quiz-hint">${isAnswered ? "Compare the answer with your notes." : "Choose an answer and confidence level."}</span>
      ${isAnswered
        ? `<button class="secondary-button" id="next-button" type="button">${currentIndex === questions.length - 1 ? "View recap" : "Next question"} <span aria-hidden="true">→</span></button>`
        : `<button class="secondary-button" id="check-button" type="button" ${selectedOption === null || confidence === null ? "disabled" : ""}>Check answer</button>`}
    </div>`;

  quizView.querySelectorAll("[data-option]").forEach((button) => {
    button.addEventListener("click", () => {
      selectedOption = question.options[Number(button.dataset.option)];
      const index = button.dataset.option;
      renderQuestion();
      quizView.querySelector(`[data-option="${index}"]`).focus();
    });
  });
  quizView.querySelectorAll("[data-confidence]").forEach((button) => {
    button.addEventListener("click", () => {
      confidence = button.dataset.confidence;
      renderQuestion();
      quizView.querySelector(`[data-confidence="${confidence}"]`).focus();
    });
  });
  quizView.querySelector("#check-button")?.addEventListener("click", checkAnswer);
  quizView.querySelector("#next-button")?.addEventListener("click", nextQuestion);
}

function checkAnswer() {
  if (selectedOption === null || confidence === null || isAnswered) return;
  isAnswered = true;
  answers.push({
    question: questions[currentIndex],
    selected: selectedOption,
    confidence,
    correct: selectedOption === questions[currentIndex].answer
  });
  showSource([questions[currentIndex].evidence]);
  renderQuestion();
  quizView.querySelector("#next-button").focus();
}

function nextQuestion() {
  if (currentIndex < questions.length - 1) {
    currentIndex += 1;
    selectedOption = null;
    confidence = null;
    isAnswered = false;
    teachbackText = "";
    teachbackRevealed = false;
    sourcePanel.hidden = true;
    renderQuestion();
    quizView.querySelector(".question-title").focus();
  } else {
    if (!isReviewRound || delayedReviewId) firstRoundAnswers = [...answers];
    if (delayedReviewId) finishDelayedReview();
    renderResults();
  }
}

function renderResults() {
  quizView.hidden = true;
  resultsView.hidden = false;
  const score = answers.filter((answer) => answer.correct).length;
  const percentage = Math.round((score / answers.length) * 100);
  const missed = answers.filter((answer) => !answer.correct);
  const confidentMisses = missed.filter((answer) => answer.confidence === "high").length;
  const pendingRepairs = firstRoundAnswers.filter((answer) => !answer.correct && answer.confidence === "high" && !repairReceipts.some((receipt) => receipt.original === answer));
  const topicGroups = new Map();
  for (const answer of firstRoundAnswers) {
    const topic = answer.question.topic;
    const key = topic ? `topic:${topic.toLowerCase()}` : `source:${answer.question.evidence}`;
    if (!topicGroups.has(key)) topicGroups.set(key, { label: topic || `Source: ${answer.question.evidence.slice(0, 80)}…`, total: 0, correct: 0, evidence: answer.question.evidence });
    const group = topicGroups.get(key);
    group.total++;
    if (answer.correct) group.correct++;
  }
  const calibration = ["low", "medium", "high"].map((level) => {
    const subset = firstRoundAnswers.filter((answer) => answer.confidence === level);
    const label = { low: "Not sure", medium: "Somewhat sure", high: "Very sure" }[level];
    return `<li>${label}: ${subset.length ? `${subset.filter((answer) => answer.correct).length}/${subset.length} correct` : "No answers"}</li>`;
  }).join("");
  const headline = score === answers.length ? "All answers correct." : score === 0 ? "Time to revisit your notes." : "A few things to revisit.";
  const review = [...answers].sort((a, b) => Number(!b.correct && b.confidence === "high") - Number(!a.correct && a.confidence === "high")).map(({ question, correct, confidence: certainty }) => `
    <article class="review-item">
      <h4><span class="review-status">${correct ? "✓" : "↗"}</span>${escapeHtml(question.question)}</h4>
      <p>${correct ? "Correct" : `Revisit: ${escapeHtml(question.answer)}`}${!correct && certainty === "high" ? " · Very sure, but incorrect" : ""}</p>
    </article>`).join("");

  resultsView.innerHTML = `<div class="results-view">
    <p class="step-label" tabindex="-1"><span>03</span> ${isReviewRound ? "Review recap" : "Your recap"}</p>
    <div class="results-score">
      <div class="score-circle">${score}<span>/${answers.length}</span></div>
      <div class="score-copy"><h3>${headline}</h3><p>${percentage}% correct · ${confidentMisses} confident ${confidentMisses === 1 ? "mistake" : "mistakes"}</p></div>
    </div>
    <p class="review-title">Question review</p>
    <div class="review-list">${review}</div>
    <section class="recap-section"><h3>Confidence calibration</h3><p>First attempts in this quiz, not a measure of mastery.</p><ul>${calibration}</ul>
      <button class="outline-button" id="save-calibration" type="button" ${savedCalibration ? "disabled" : ""}>${savedCalibration ? "Confidence totals saved" : "Save confidence totals"}</button>
      <p>Saving stores only these counts in this browser.</p></section>
    <section class="recap-section"><h3>Exam readiness map</h3><p>First-attempt results grouped by source topic. A small quiz cannot predict exam readiness.</p>
      ${[...topicGroups.values()].map((group) => `<article class="review-item"><h4>${escapeHtml(group.label)}</h4><p>${group.correct}/${group.total} correct · ${group.correct < group.total ? "Review this source" : "Practiced"}</p><p>“${escapeHtml(group.evidence)}”</p></article>`).join("")}</section>
    ${repairReceipts.length ? `<section class="receipt-list"><p class="review-title">Learning receipts</p>${repairReceipts.map((receipt) => `
      <article class="review-item">
        <h4>${escapeHtml(receipt.original.question.question)}</h4>
        <p>You were very sure on the original question and chose an incorrect answer. You explained your reasoning, revisited the source, and ${receipt.correct ? "answered the new question correctly" : "answered the new question incorrectly"}.</p>
        <p><strong>New question:</strong> ${escapeHtml(receipt.retest.question)}</p>
        <p><strong>Your answer:</strong> ${escapeHtml(receipt.selected)} · <strong>Correct answer:</strong> ${escapeHtml(receipt.retest.answer)}</p>
        <p><strong>Source:</strong> “${escapeHtml(receipt.evidence)}”</p>
      </article>`).join("")}</section>` : ""}
    <div class="result-actions">
      ${pendingRepairs.length && appMode === "ai" ? `<button class="secondary-button" id="repair-button" type="button">Revisit confident mistakes (${pendingRepairs.length})</button>` : ""}
      ${missed.length ? `<button class="secondary-button" id="retry-button" type="button">Study missed (${missed.length})</button>` : ""}
      ${firstRoundAnswers.some((answer) => !answer.correct && answer.confidence === "high") && !isReviewRound ? `<button class="outline-button" id="schedule-button" type="button" ${savedSchedule ? "disabled" : ""}>${savedSchedule ? "Review scheduled" : "Schedule confident mistakes"}</button>` : ""}
      <a class="source-link" href="#source-panel">View coverage map ↗</a>
      <button class="outline-button" id="print-button" type="button">Print study sheet</button>
      <button class="text-button" id="restart-button" type="button">Start again ↗</button>
    </div>
    ${pendingRepairs.length && appMode !== "ai" ? '<p class="option-note">AI mode is required to compare your reasoning and create a different question. You can still study missed questions.</p>' : ""}
    ${firstRoundAnswers.some((answer) => !answer.correct && answer.confidence === "high") && !isReviewRound ? '<p class="option-note">Scheduling stores those questions, answer choices, and source excerpts in this browser. Return here after 24 hours; no background alert is sent.</p>' : ""}
  </div>`;
  showSource(originalQuestions.map((question) => question.evidence), true);
  resultsView.querySelector("#repair-button")?.addEventListener("click", () => renderRepairForm(pendingRepairs[0]));
  resultsView.querySelector("#save-calibration").addEventListener("click", () => {
    try {
      const history = readHistory();
      for (const answer of firstRoundAnswers) {
        history.calibration[answer.confidence].total++;
        if (answer.correct) history.calibration[answer.confidence].correct++;
      }
      writeHistory(history);
      savedCalibration = true;
      renderHistory("Confidence totals saved on this browser.");
      renderResults();
    } catch (error) { renderHistory(`Could not save confidence totals: ${error.message}`); }
  });
  resultsView.querySelector("#schedule-button")?.addEventListener("click", () => {
    try {
      const history = readHistory();
      const items = firstRoundAnswers.filter((answer) => !answer.correct && answer.confidence === "high");
      if (history.reviews.length + items.length > 100) throw new Error("The review list is full; remove some reviews first.");
      for (const answer of items) history.reviews.push({ id: crypto.randomUUID(), question: answer.question, due: Date.now() + DAY, stage: 0 });
      writeHistory(history);
      savedSchedule = true;
      renderHistory(`${items.length} ${items.length === 1 ? "review" : "reviews"} scheduled for tomorrow.`);
      renderResults();
    } catch (error) { renderHistory(`Could not schedule reviews: ${error.message}`); }
  });
  resultsView.querySelector("#retry-button")?.addEventListener("click", () => {
    questions = missed.map((answer) => answer.question);
    currentIndex = 0;
    selectedOption = null;
    confidence = null;
    isAnswered = false;
    isReviewRound = true;
    isTeachback = false;
    answers = [];
    sourcePanel.hidden = true;
    resultsView.hidden = true;
    quizView.hidden = false;
    renderQuestion();
    quizView.querySelector(".question-title").focus();
  });
  resultsView.querySelector("#print-button").addEventListener("click", printStudySheet);
  resultsView.querySelector("#restart-button").addEventListener("click", resetSession);
  resultsView.querySelector(".step-label").focus();
}

function renderRepairForm(original, reasoning = "", error = "") {
  resultsView.hidden = true;
  quizView.hidden = false;
  showSource([original.question.evidence]);
  quizView.innerHTML = `<p class="step-label"><span>04</span> Revisit a confident mistake</p>
    <h2 class="question-title repair-title" tabindex="-1">${escapeHtml(original.question.question)}</h2>
    <p class="repair-copy">You chose “${escapeHtml(original.selected)}” and were very sure. What was your reasoning?</p>
    <label class="repair-label" for="reasoning">Explain in your own words</label>
    <textarea id="reasoning" class="repair-input" maxlength="1500" placeholder="I chose this because…">${escapeHtml(reasoning)}</textarea>
    <p class="repair-copy">Your reasoning and this source passage will be sent to the AI provider. AI feedback can be wrong; check it against your notes.</p>
    <p class="form-error" id="repair-error" role="alert" ${error ? "" : "hidden"}>${escapeHtml(error)}</p>
    <div class="result-actions">
      <button class="secondary-button" id="compare-button" type="button">Compare reasoning</button>
      <button class="outline-button" id="repair-back" type="button">Back to recap</button>
    </div>`;
  quizView.querySelector("#repair-back").addEventListener("click", () => {
    sessionVersion++;
    repairBusy = false;
    renderResults();
  });
  quizView.querySelector("#compare-button").addEventListener("click", async () => {
    if (repairBusy) return;
    const text = quizView.querySelector("#reasoning").value.trim();
    const errorElement = quizView.querySelector("#repair-error");
    if (text.length < 10 || text.length > 1500) {
      errorElement.textContent = "Write between 10 and 1,500 characters about your reasoning.";
      errorElement.hidden = false;
      return;
    }
    repairBusy = true;
    const version = sessionVersion;
    const button = quizView.querySelector("#compare-button");
    button.disabled = true;
    button.textContent = "Comparing…";
    errorElement.hidden = true;
    try {
      const response = await fetch("/api/repair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ original: original.question, selected: original.selected, reasoning: text })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not compare your reasoning.");
      if (version !== sessionVersion) return;
      renderRepairQuestion(original, payload);
    } catch (error) {
      if (version === sessionVersion) renderRepairForm(original, text, error.message);
    } finally {
      if (version === sessionVersion) repairBusy = false;
    }
  });
  quizView.querySelector(error ? "#reasoning" : ".question-title").focus();
}

function renderRepairQuestion(original, repair, selection = null, checked = false) {
  const question = repair.retest;
  showSource([repair.evidence, question.evidence]);
  quizView.innerHTML = `<p class="step-label"><span>04</span> Compare and retest</p>
    <div class="feedback"><p class="feedback-heading">AI comparison</p>
      <p class="feedback-copy">${escapeHtml(repair.feedback)}</p>
      <div class="evidence"><p class="evidence-label">Check against your notes</p><blockquote>“${escapeHtml(repair.evidence)}”</blockquote><a class="source-link" href="#source-panel">See highlighted passage ↗</a></div>
      <p class="repair-copy">AI can be wrong; use your notes to judge this comparison.</p>
    </div>
    <p class="question-label repair-question-label">Try a different question</p>
    <h2 class="question-title" tabindex="-1">${escapeHtml(question.question)}</h2>
    <div class="option-list">${question.options.map((option, index) => {
      const state = checked && option === question.answer ? " correct" : checked && option === selection ? " incorrect" : option === selection ? " selected" : "";
      return `<button class="option-button${state}" type="button" data-retest="${index}" aria-pressed="${option === selection}" ${checked ? "disabled" : ""}><span class="option-key">${"ABCD"[index]}</span><span>${escapeHtml(option)}</span></button>`;
    }).join("")}</div>
    ${checked ? `<div class="feedback"><p class="feedback-heading">${selection === question.answer ? "Correct." : "Not quite."}</p><p class="feedback-copy">${escapeHtml(question.explanation)}</p><div class="evidence"><p class="evidence-label">Source for the new question</p><blockquote>“${escapeHtml(question.evidence)}”</blockquote></div></div>` : ""}
    <div class="result-actions">
      ${checked ? '<button class="secondary-button" id="receipt-button" type="button">View receipt</button>' : `<button class="secondary-button" id="check-retest" type="button" ${selection === null ? "disabled" : ""}>Check answer</button><button class="outline-button" id="repair-back" type="button">Back to recap</button>`}
    </div>`;
  quizView.querySelectorAll("[data-retest]").forEach((button) => {
    button.addEventListener("click", () => {
      const index = Number(button.dataset.retest);
      renderRepairQuestion(original, repair, question.options[index]);
      quizView.querySelector(`[data-retest="${index}"]`).focus();
    });
  });
  quizView.querySelector("#repair-back")?.addEventListener("click", renderResults);
  quizView.querySelector("#check-retest")?.addEventListener("click", () => {
    if (selection === null) return;
    repairReceipts.push({ original, retest: question, selected: selection, correct: selection === question.answer, evidence: repair.evidence });
    renderRepairQuestion(original, repair, selection, true);
    quizView.querySelector("#receipt-button").focus();
  });
  quizView.querySelector("#receipt-button")?.addEventListener("click", renderResults);
  if (selection === null) quizView.querySelector(".question-title").focus();
}

function printStudySheet() {
  const missed = firstRoundAnswers.filter((answer) => !answer.correct);
  const items = missed.map(({ question, selected, confidence: certainty }, index) => `
    <article class="print-item">
      <h2>${index + 1}. ${escapeHtml(question.question)}</h2>
      <p><strong>Your answer:</strong> ${escapeHtml(selected)}${certainty === "high" ? " (very sure)" : ""}</p>
      <p><strong>Correct answer:</strong> ${escapeHtml(question.answer)}</p>
      <p><strong>Explanation:</strong> ${escapeHtml(question.explanation)}</p>
      <blockquote>“${escapeHtml(question.evidence)}”</blockquote>
    </article>`).join("");
  printSheet.innerHTML = `<h1>StudySprint · Study sheet</h1>
    <p>Original quiz: ${firstRoundAnswers.filter((answer) => answer.correct).length} of ${firstRoundAnswers.length} correct.</p>
    <p>Review these missed questions against your notes.</p>
    ${items || "<p>No missed questions in the original quiz.</p>"}`;
  window.print();
}

function renderCard() {
  const card = cards[currentIndex];
  quizView.innerHTML = `<div class="quiz-topline">
    <p class="step-label"><span>02</span> Flashcards</p>
    <span class="quiz-progress-label">Card ${currentIndex + 1} of ${cards.length}</span>
  </div>
  <progress class="quiz-progress" aria-label="Flashcard progress" value="${currentIndex + 1}" max="${cards.length}">${currentIndex + 1} of ${cards.length}</progress>
  <p class="question-label">What does this term mean?</p>
  <h2 class="question-title" tabindex="-1">${escapeHtml(card.term)}</h2>
  <button class="flashcard" id="flip-button" type="button" aria-expanded="${isFlipped}">
    <span class="flashcard-label">${isFlipped ? "Definition · select to turn back" : "Think of the definition, then turn the card"}</span>
    <span class="flashcard-content">${isFlipped ? escapeHtml(card.definition) : "Reveal definition ↗"}</span>
  </button>
  ${isFlipped ? `<div class="evidence card-evidence"><p class="evidence-label">From your notes</p><blockquote>“${escapeHtml(card.evidence)}”</blockquote><a class="source-link" href="#source-panel">See highlighted passage ↗</a></div>` : ""}
  <div class="quiz-actions">
    <button class="outline-button" id="previous-card" type="button" ${currentIndex === 0 ? "disabled" : ""}>Previous</button>
    ${currentIndex === cards.length - 1
      ? '<button class="secondary-button" id="finish-cards" type="button">Finish cards</button>'
      : '<button class="secondary-button" id="next-card" type="button">Next card →</button>'}
  </div>`;
  quizView.querySelector("#flip-button").addEventListener("click", () => {
    isFlipped = !isFlipped;
    if (isFlipped) showSource([card.evidence]);
    else sourcePanel.hidden = true;
    renderCard();
    quizView.querySelector("#flip-button").focus();
  });
  quizView.querySelector("#previous-card").addEventListener("click", () => moveCard(-1));
  quizView.querySelector("#next-card")?.addEventListener("click", () => moveCard(1));
  quizView.querySelector("#finish-cards")?.addEventListener("click", resetSession);
}

function moveCard(direction) {
  currentIndex += direction;
  isFlipped = false;
  sourcePanel.hidden = true;
  renderCard();
  quizView.querySelector(".question-title").focus();
}

function resetSession() {
  sessionVersion++;
  repairBusy = false;
  questions = [];
  originalQuestions = [];
  cards = [];
  sessionNotes = "";
  currentIndex = 0;
  selectedOption = null;
  confidence = null;
  isAnswered = false;
  isFlipped = false;
  isReviewRound = false;
  answers = [];
  firstRoundAnswers = [];
  repairReceipts = [];
  isTeachback = false;
  teachbackText = "";
  teachbackRevealed = false;
  savedCalibration = false;
  savedSchedule = false;
  delayedReviewId = null;
  printSheet.innerHTML = "";
  sourcePanel.hidden = true;
  resultsView.hidden = true;
  quizView.hidden = true;
  emptyState.hidden = false;
  notesInput.focus();
}

async function generateSprint() {
  if (isGenerating) return;
  showError("");
  isGenerating = true;
  const version = ++sessionVersion;
  repairBusy = false;
  const submittedNotes = notesInput.value.trim();
  const activity = activitySelect.value;
  const serverActivity = activity === "teachback" ? "quiz" : activity;
  const style = styleSelect.value;
  const count = Number(countSelect.value);
  updateInputState();
  generateButton.textContent = activity === "cards" ? "Creating cards…" : "Creating quiz…";
  try {
    const response = await fetch("/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ notes: submittedNotes, count, activity: serverActivity, style })
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Could not create study material from those notes.");
    if (version !== sessionVersion) return;
    const items = activity === "cards" ? payload.cards : payload.questions;
    if (!Array.isArray(items) || items.length < 1) {
      throw new Error("The notes didn’t support enough reliable study material. Add more definitions or key ideas and try again.");
    }
    sessionNotes = submittedNotes;
    questions = activity !== "cards" ? items : [];
    originalQuestions = [...questions];
    cards = activity === "cards" ? items : [];
    currentIndex = 0;
    selectedOption = null;
    confidence = null;
    isAnswered = false;
    isFlipped = false;
    isReviewRound = false;
    isTeachback = activity === "teachback";
    teachbackText = "";
    teachbackRevealed = false;
    savedCalibration = false;
    savedSchedule = false;
    delayedReviewId = null;
    answers = [];
    firstRoundAnswers = [];
    repairReceipts = [];
    printSheet.innerHTML = "";
    sourcePanel.hidden = true;
    emptyState.hidden = true;
    resultsView.hidden = true;
    quizView.hidden = false;
    if (activity === "cards") renderCard();
    else renderQuestion();
    quizView.querySelector(".question-title").focus();
  } catch (error) {
    if (version === sessionVersion) showError(error.message);
  } finally {
    isGenerating = false;
    updateInputState();
  }
}

async function checkContradictions() {
  if (conflictBusy || appMode !== "ai") return;
  const notes = notesInput.value.trim();
  const version = ++conflictVersion;
  conflictBusy = true;
  updateInputState();
  conflictButton.textContent = "Checking notes…";
  conflictResults.innerHTML = "";
  try {
    const response = await fetch("/api/contradictions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ notes })
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Could not check the notes.");
    if (version !== conflictVersion) return;
    conflictResults.innerHTML = payload.conflicts.length
      ? `<p class="option-note">Possible conflicts — compare both passages in context. AI can be wrong.</p>${payload.conflicts.map((item) => `<article class="review-item"><p>${escapeHtml(item.explanation)}</p><blockquote>“${escapeHtml(item.first)}”</blockquote><blockquote>“${escapeHtml(item.second)}”</blockquote></article>`).join("")}`
      : '<p class="option-note">No clear conflicts found. This check can miss conflicts; review your notes.</p>';
  } catch (error) {
    if (version === conflictVersion) conflictResults.innerHTML = `<p class="form-error" role="alert">${escapeHtml(error.message)}</p>`;
  } finally {
    conflictBusy = false;
    conflictButton.textContent = "Find possible conflicts";
    updateInputState();
  }
}

notesInput.addEventListener("input", () => {
  cancelImport();
  conflictVersion++;
  conflictResults.innerHTML = "";
  updateInputState();
});
activitySelect.addEventListener("change", updateInputState);
sampleButton.addEventListener("click", () => {
  cancelImport();
  conflictVersion++;
  conflictResults.innerHTML = "";
  notesInput.value = SAMPLE_NOTES;
  updateInputState();
  showError("");
  notesInput.focus();
});
notesFile.addEventListener("change", () => {
  const file = notesFile.files[0];
  notesFile.value = "";
  if (file) {
    pdfFile = null;
    pdfPageCount = 0;
    pdfPages.hidden = true;
    importNotes(file);
  }
});
pdfImportPages.addEventListener("click", () => {
  const start = Number(pdfStartPage.value);
  const end = Number(pdfEndPage.value);
  if (!pdfFile || !Number.isInteger(start) || !Number.isInteger(end) || start < 1 || start > end || end > pdfPageCount) {
    showError(`Choose a valid page range between 1 and ${pdfPageCount}.`);
    return;
  }
  importNotes(pdfFile, { start, end });
});
generateButton.addEventListener("click", generateSprint);
conflictButton.addEventListener("click", checkContradictions);
clearHistory.addEventListener("click", () => {
  if (!confirm("Delete saved confidence totals and scheduled reviews from this browser?")) return;
  try {
    localStorage.removeItem(HISTORY_KEY);
    renderHistory("Saved study data deleted.");
  } catch (error) { renderHistory(`Could not delete saved study data: ${error.message}`); }
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) renderHistory(); });

loadStatus();
updateInputState();
renderHistory();
