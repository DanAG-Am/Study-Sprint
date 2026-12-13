const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { createServer, makeLocalQuestions, validateQuestions } = require("../server");

const notes = [
  "Active recall is a study technique where learners retrieve information from memory without looking at the material.",
  "Spaced repetition is a learning strategy that reviews information at increasing intervals over time.",
  "Interleaving is the practice of switching between different topics or problem types during one study session.",
  "Working memory is the limited-capacity system that temporarily holds and manipulates information for current tasks.",
  "The testing effect is the finding that retrieving information through tests can improve long-term retention more than restudying."
].join("\n");

function aiPayload(content, request) {
  const prompt = JSON.parse(request.messages[1].content);
  if (!Array.isArray(prompt.passages)) return content;
  const normal = (text) => text.replace(/\s+/g, " ").trim();
  const convert = (item) => {
    if (!item || item.source_id !== undefined) return item;
    const source_id = prompt.passages.findIndex((passage) => normal(passage.text).includes(normal(item.evidence || ""))) + 1;
    if (item.options) {
      return { question: item.question, options: item.options, answer_index: item.options.indexOf(item.answer), explanation: item.explanation, source_id, topic: item.topic || "" };
    }
    return { term: item.term, definition: item.definition, source_id };
  };
  if (Array.isArray(content?.questions)) return { ...content, questions: content.questions.map(convert) };
  if (Array.isArray(content?.cards)) return { ...content, cards: content.cards.map(convert) };
  return content;
}

async function withServer(run, env = {}) {
  const server = createServer({ env });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("local generation returns questions with exact supporting notes", () => {
  const questions = makeLocalQuestions(notes, 3);
  assert.equal(questions.length, 3);
  for (const question of questions) {
    assert.ok(notes.includes(question.evidence));
    assert.ok(question.evidence.toLowerCase().includes(question.answer.toLowerCase()));
    assert.equal(question.options.length, 4);
    assert.ok(question.options.includes(question.answer));
  }
  assert.equal(validateQuestions(questions, notes, 3).length, 3);
  assert.equal(validateQuestions(questions, notes, 3)[0].topic, "Active recall");
});

test("source validation rejects invented evidence", () => {
  const questions = makeLocalQuestions(notes, 3);
  questions[0].evidence = "This sentence is not in the submitted notes.";
  assert.throws(() => validateQuestions(questions, notes, 3), /source-grounding/);
});

test("question topic must be grounded in its evidence", () => {
  const questions = makeLocalQuestions(notes, 3);
  questions[0].topic = "Invented topic";
  assert.throws(() => validateQuestions(questions, notes, 3), /source-grounding/);
  questions[0].topic = "";
  assert.equal(validateQuestions(questions, notes, 3)[0].topic, "Active recall");
});

test("local generation supports three definition-style notes", () => {
  const threeNotes = notes.split("\n").slice(0, 3).join("\n");
  const questions = makeLocalQuestions(threeNotes, 3);
  assert.equal(questions.length, 3);
  assert.ok(questions.every((question) => question.options.length === 3));
  assert.equal(validateQuestions(questions, threeNotes, 3).length, 3);
});

test("quiz endpoint rejects notes that are too short", async () => {
  await withServer(async (origin) => {
    const response = await fetch(`${origin}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ notes: "Too short.", count: 3 })
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /120 characters/);
  });
});

test("local endpoint returns a complete grounded quiz", async () => {
  await withServer(async (origin) => {
    const response = await fetch(`${origin}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ notes, count: 3 })
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.mode, "local");
    assert.equal(payload.questions.length, 3);
    for (const question of payload.questions) assert.ok(notes.includes(question.evidence));
  });
});

test("status endpoint distinguishes local demo mode", async () => {
  await withServer(async (origin) => {
    const response = await fetch(`${origin}/api/status`);
    assert.deepEqual(await response.json(), { mode: "local", model: null });
  });
});

test("document readers are served as scripts without exposing other dependency files", async () => {
  await withServer(async (origin) => {
    for (const asset of ["/vendor/pdf.mjs", "/vendor/pdf.worker.mjs", "/vendor/mammoth.js"]) {
      const response = await fetch(`${origin}${asset}`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type"), /^text\/javascript/);
      assert.ok((await response.text()).length > 0);
    }
    assert.equal((await fetch(`${origin}/vendor/other.js`)).status, 404);
  });
});

test("Gemini mode sends requests to Gemini and reports provider errors", async () => {
  const originalFetch = global.fetch;
  const requests = [];
  let providerStatus = 200;
  global.fetch = async (url, options) => {
    if (url !== "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions") {
      return originalFetch(url, options);
    }
    requests.push(options);
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(aiPayload({ questions: makeLocalQuestions(notes, 3) }, JSON.parse(options.body))) } }]
    }), { status: providerStatus, headers: { "content-type": "application/json" } });
  };
  try {
    await withServer(async (origin) => {
      assert.deepEqual(await (await fetch(`${origin}/api/status`)).json(), {
        mode: "ai", model: "gemini-3.1-flash-lite"
      });
      const generate = () => fetch(`${origin}/api/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ notes, count: 3 })
      });
      const result = await generate();
      assert.equal(result.status, 200);
      assert.equal((await result.json()).mode, "ai");
      assert.equal(requests[0].headers.authorization, "Bearer test-key");
      assert.equal(JSON.parse(requests[0].body).model, "gemini-3.1-flash-lite");
      const format = JSON.parse(requests[0].body).response_format;
      assert.equal(format.type, "json_schema");
      assert.equal(format.json_schema.schema.properties.questions.maxItems, 3);
      assert.deepEqual(format.json_schema.schema.properties.questions.items.required,
        ["question", "options", "answer_index", "explanation", "source_id", "topic"]);
      providerStatus = 429;
      const limited = await generate();
      assert.equal(limited.status, 502);
      assert.match((await limited.json()).error, /HTTP 429/);
      assert.equal(requests.length, 2);
    }, { GEMINI_API_KEY: "test-key" });
    providerStatus = 200;
    await withServer(async (origin) => {
      assert.deepEqual(await (await fetch(`${origin}/api/status`)).json(), {
        mode: "ai", model: "custom-model"
      });
      const result = await fetch(`${origin}/api/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ notes, count: 3 })
      });
      assert.equal(result.status, 200);
      assert.equal(JSON.parse(requests.at(-1).body).model, "custom-model");
    }, { GEMINI_API_KEY: "test-key", GEMINI_MODEL: "custom-model" });
  } finally {
    global.fetch = originalFetch;
  }
});

test("local flashcards contain terms and definitions from their evidence", async () => {
  await withServer(async (origin) => {
    const response = await fetch(`${origin}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ notes, count: 3, activity: "cards" })
    });
    assert.equal(response.status, 200);
    const { cards } = await response.json();
    assert.equal(cards.length, 3);
    for (const card of cards) {
      assert.ok(notes.includes(card.evidence));
      assert.ok(card.evidence.includes(card.term));
      assert.ok(card.evidence.includes(card.definition));
    }
  });
});

test("local mode rejects application questions rather than substituting definitions", async () => {
  await withServer(async (origin) => {
    const response = await fetch(`${origin}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ notes, count: 3, activity: "quiz", style: "application" })
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /require AI mode/);
  });
});

test("AI mode requests the selected style and validates returned flashcards", async () => {
  let prompt = "";
  let received;
  let content = { questions: makeLocalQuestions(notes, 3) };
  const provider = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      received = JSON.parse(body);
      prompt = received.messages[0].content;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(aiPayload(content, received)) } }] }));
    });

  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  try {
    const env = { GEMINI_API_KEY: "test-key", GEMINI_BASE_URL: `http://127.0.0.1:${provider.address().port}` };
    await withServer(async (origin) => {
      const request = (body) => fetch(`${origin}/api/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ notes, count: 3, ...body })
      });
      const quiz = await request({ activity: "quiz", style: "mixed" });
      assert.equal(quiz.status, 200);
      assert.match(prompt, /mix of definition and application/);
      content = { cards: [
        { term: "Active recall", definition: "a study technique where learners retrieve information from memory without looking at the material", evidence: notes.split("\n")[0] },
        { term: "Spaced repetition", definition: "a learning strategy that reviews information at increasing intervals over time", evidence: notes.split("\n")[1] },
        { term: "Interleaving", definition: "the practice of switching between different topics or problem types during one study session", evidence: notes.split("\n")[2] }
      ] };
      const cards = await request({ activity: "cards" });
      assert.equal(cards.status, 200);
      assert.equal((await cards.json()).cards.length, 3);
      assert.equal(received.response_format.json_schema.schema.properties.cards.maxItems, 3);
      assert.deepEqual(received.response_format.json_schema.schema.properties.cards.items.required, ["term", "definition", "source_id"]);
      content.cards[0].evidence = "A made-up passage that isn't in the notes.";
      const invalid = await request({ activity: "cards" });
      assert.equal(invalid.status, 502);
      assert.match((await invalid.json()).error, /invalid source passage/);
    }, env);
  } finally {
    await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
  }
});

test("AI accepts fewer items and paraphrased answers while preserving source excerpts", async () => {
  const sourceNotes = notes.replace("retrieve information", "retrieve\ninformation");
  const question = makeLocalQuestions(notes, 3)[0];
  question.answer = "Recalling material without reading it";
  question.options[0] = question.answer;
  let content = { questions: [question] };
  const provider = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(aiPayload(content, JSON.parse(body))) } }] }));
    });
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  try {
    await withServer(async (origin) => {
      const request = (activity) => fetch(`${origin}/api/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ notes: sourceNotes, count: 3, activity })
      });
      const quiz = await request("quiz");
      assert.equal(quiz.status, 200);
      const result = await quiz.json();
      assert.equal(result.questions.length, 1);
      assert.equal(result.questions[0].answer, question.answer);
      assert.ok(sourceNotes.includes(result.questions[0].evidence));
      assert.match(result.questions[0].evidence, /retrieve\ninformation/);
      content = { cards: [{ term: "Retrieval practice", definition: "Remembering without looking at the material", evidence: question.evidence }] };
      const cards = await request("cards");
      assert.equal(cards.status, 200);
      assert.ok(sourceNotes.includes((await cards.json()).cards[0].evidence));
      content = { conflicts: [{ first: question.evidence, second: notes.split("\n")[1], explanation: "Check whether these descriptions conflict." }] };
      const conflicts = await fetch(`${origin}/api/contradictions`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ notes: sourceNotes })
      });
      assert.equal(conflicts.status, 200);
      const conflict = (await conflicts.json()).conflicts[0];
      assert.ok(sourceNotes.includes(conflict.first));
      assert.match(conflict.first, /retrieve\ninformation/);
    }, { GEMINI_API_KEY: "test-key", GEMINI_BASE_URL: `http://127.0.0.1:${provider.address().port}` });
  } finally {
    await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
  }
});

test("AI passage references resolve to the original PDF-style notes and invalid references fail", async () => {
  const pdfNotes = [
    "First section: " + "A lesson about saving money. ".repeat(9),
    "Second section: " + "A lesson about interest rates. ".repeat(9),
    "Third section: " + "A lesson about spending plans. ".repeat(9)
  ].join("\n");
  let sourceId = 2;
  let answerIndex = 1;
  let received;
  const provider = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      received = JSON.parse(body);
      const question = {
        question: "Which concept is described?",
        options: ["Option A", "Option B", "Option C", "Option D"],
        answer_index: answerIndex,
        explanation: "Check the selected passage.",
        source_id: sourceId,
        topic: "Not a quoted topic"
      };
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ questions: [question] }) } }] }));
    });
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  try {
    await withServer(async (origin) => {
      const generate = () => fetch(`${origin}/api/generate`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ notes: pdfNotes, count: 3 })
      });
      const valid = await generate();
      assert.equal(valid.status, 200);
      const question = (await valid.json()).questions[0];
      const passages = JSON.parse(received.messages[1].content).passages;
      assert.ok(passages.length >= 2);
      assert.ok(passages.every((passage) => passage.text.length <= 500 && pdfNotes.includes(passage.text)));
      assert.equal(question.evidence, passages[1].text);
      assert.equal(question.answer, "Option B");
      assert.equal(question.topic, "");

      sourceId = passages.length + 1;
      const badSource = await generate();
      assert.equal(badSource.status, 502);
      assert.match((await badSource.json()).error, /invalid source passage/);

      sourceId = 1;
      answerIndex = 5;
      const badAnswer = await generate();
      assert.equal(badAnswer.status, 502);
      assert.match((await badAnswer.json()).error, /invalid answer option/);
    }, { GEMINI_API_KEY: "test-key", GEMINI_BASE_URL: `http://127.0.0.1:${provider.address().port}` });
  } finally {
    await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
  }
});

test("AI retries invalid quiz and conflict results once without accepting fabricated sources", async () => {
  const requests = [];
  let responses = [];
  const provider = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      requests.push(JSON.parse(body));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(aiPayload(responses.shift(), JSON.parse(body))) } }] }));
    });
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  try {
    await withServer(async (origin) => {
      const post = (route) => fetch(`${origin}/api/${route}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ notes, count: 3 })
      });
      responses = [{ questions: [] }, { questions: makeLocalQuestions(notes, 3) }];
      assert.equal((await post("generate")).status, 200);
      assert.equal(requests.length, 2);
      assert.match(requests[1].messages.at(-1).content, /previous response was rejected/);

      responses = [{ questions: [] }, { questions: [] }];
      const empty = await post("generate");
      assert.equal(empty.status, 502);
      assert.match((await empty.json()).error, /returned 0 questions/);
      responses = [{}, {}];
      const missing = await post("generate");
      assert.equal(missing.status, 502);
      assert.match((await missing.json()).error, /did not contain a questions array/);

      const conflict = { first: notes.split("\n")[0], second: notes.split("\n")[1], explanation: "Check these potentially conflicting statements." };
      responses = [{ conflicts: [{ ...conflict, second: "A fabricated passage not present in the notes." }] }, { conflicts: [conflict] }];
      const result = await post("contradictions");
      assert.equal(result.status, 200);
      assert.deepEqual((await result.json()).conflicts, [conflict]);

      responses = [{ conflicts: [{ ...conflict, second: "A fabricated passage not present in the notes." }] }, { conflicts: [{ ...conflict, second: "A fabricated passage not present in the notes." }] }];
      const invalid = await post("contradictions");
      assert.equal(invalid.status, 502);
      assert.match((await invalid.json()).error, /after two attempts/);
      assert.equal(requests.length, 10);
    }, { GEMINI_API_KEY: "test-key", GEMINI_BASE_URL: `http://127.0.0.1:${provider.address().port}` });
  } finally {
    await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
  }
});

test("repair requires AI mode", async () => {
  await withServer(async (origin) => {
    const response = await fetch(`${origin}/api/repair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({})
    });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /AI mode is required/);
  });
});

test("repair checks reasoning, sources, and the new question", async () => {
  const original = makeLocalQuestions(notes, 3)[0];
  const selected = original.options.find((option) => option !== original.answer);
  let content = {
    feedback: "Your reasoning describes a different study method; compare it with the passage.",
    evidence: original.evidence,
    retest: { ...original, question: "A student closes their notes and tries to recall the material. Which description fits this method?" }
  };
  let received;
  const provider = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      received = JSON.parse(body);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }));
    });

  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  try {
    const env = { GEMINI_API_KEY: "test-key", GEMINI_BASE_URL: `http://127.0.0.1:${provider.address().port}` };
    await withServer(async (origin) => {
      const request = (overrides = {}) => fetch(`${origin}/api/repair`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ original, selected, reasoning: "I thought it meant reviewing over time.", ...overrides })
      });
      const response = await request();
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.notEqual(result.retest.question, original.question);
      assert.equal(result.retest.answer, original.answer);
      assert.equal(JSON.parse(received.messages[1].content).learner_selected_answer, selected);
      assert.equal((await request({ reasoning: "short" })).status, 400);
      assert.equal((await request({ selected: original.answer })).status, 400);
      content = { ...content, evidence: "This passage is not in the original source." };
      assert.equal((await request()).status, 502);
      content = { ...content, evidence: original.evidence, retest: original };
      assert.equal((await request()).status, 502);
      content = { unsupported: true };
      const unsupported = await request();
      assert.equal(unsupported.status, 502);
      assert.match((await unsupported.json()).error, /did not support a different question/);
    }, env);
  } finally {
    await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
  }
});

test("contradiction check requires AI and validates both quoted passages", async () => {
  await withServer(async (origin) => {
    const response = await fetch(`${origin}/api/contradictions`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ notes })
    });
    assert.equal(response.status, 503);
  });
  let content = { conflicts: [{ first: notes.split("\n")[0], second: notes.split("\n")[1], explanation: "Check whether these descriptions conflict." }] };
  const provider = http.createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }));
    });
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  try {
    await withServer(async (origin) => {
      const request = () => fetch(`${origin}/api/contradictions`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ notes })
      });
      const valid = await request();
      assert.equal(valid.status, 200);
      assert.equal((await valid.json()).conflicts.length, 1);
      content = { conflicts: [] };
      assert.deepEqual((await (await request()).json()).conflicts, []);
      content = { conflicts: [{ first: notes.split("\n")[0], second: "A fabricated passage not present in the notes.", explanation: "These descriptions are incompatible." }] };
      assert.equal((await request()).status, 502);
    }, { GEMINI_API_KEY: "test-key", GEMINI_BASE_URL: `http://127.0.0.1:${provider.address().port}` });
  } finally {
    await new Promise((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
  }
});
