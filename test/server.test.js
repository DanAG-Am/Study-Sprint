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
      choices: [{ message: { content: JSON.stringify({ questions: makeLocalQuestions(notes, 3) }) } }]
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
      assert.deepEqual(JSON.parse(requests[0].body).response_format, { type: "json_object" });
      providerStatus = 429;
      const limited = await generate();
      assert.equal(limited.status, 502);
      assert.match((await limited.json()).error, /HTTP 429/);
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
  let content = { questions: makeLocalQuestions(notes, 3) };
  const provider = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      prompt = JSON.parse(body).messages[0].content;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }));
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
      content.cards[0].evidence = "A made-up passage that isn't in the notes.";
      const invalid = await request({ activity: "cards" });
      assert.equal(invalid.status, 502);
      assert.match((await invalid.json()).error, /source-grounding/);
    }, env);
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
