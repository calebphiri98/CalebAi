const { GoogleGenAI } = require("@google/genai");
const { searchWeb } = require("./webSearch.service.js");
const groq = require("./groq.service.js");

const positiveMs = (name, floor, ceiling) => {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value > 0 ? Math.min(ceiling, Math.max(floor, value)) : floor;
};
const SDK_TIMEOUT_MS = positiveMs("AI_HTTP_TIMEOUT_MS", 900000, 1800000);
const ATTACHMENT_PREP_MS = positiveMs("ATTACHMENT_PREP_TIMEOUT_MS", 300000, 900000);
const ATTACHMENT_TOTAL_MS = positiveMs("ATTACHMENT_TOTAL_TIMEOUT_MS", 1200000, 3600000);
const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY, httpOptions:{timeout:SDK_TIMEOUT_MS}
});

const MODEL = process.env.GEMINI_MODEL || "gemini-3-flash-preview";
const FALLBACK_MODELS = (process.env.FALLBACK_MODELS || process.env.FALLBACK_MODEL || "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
const TIMEZONE = process.env.TIMEZONE || "Africa/Blantyre";
const MAX_TOOL_ROUNDS = 3;
const MAX_SOURCES = 4;
const SOURCE_CHARS = 800;
const FIRST_TOKEN_TIMEOUT_MS = Number(process.env.FIRST_TOKEN_TIMEOUT_MS) || 12000;
const ATTACHMENT_TIMEOUT_MS = positiveMs("ATTACHMENT_TIMEOUT_MS", 300000, 900000);
const MAX_MODELS_PER_REQUEST = 8;
const BUSY_ATTEMPTS = 2;
const BUSY_STATUS = new Set([500, 503, 504]);

const COOLDOWN_MS = {
    timeout: 60000,
    busy: 30000,
    missing: 3600000,
    quotaMin: 5000,
    quotaMax: 12 * 3600000
};

const cooldowns = new Map();

const FAST_THINKING = { thinkingLevel: "minimal" };

const PERSONAL_PATTERN =
    /\b(i am|i'm|im|my name|call me|i study|i work|i live|i like|i love|i prefer|i use|i want|my project|my goal|my course|remember that)\b/i;

const SEARCH_TOOL = {
    name: "search_web",
    description:
        "Search the web for current or recent information. Use it for news, who currently holds a position, prices, weather, sports results, latest versions, and any fact that may have changed over time.",
    parametersJsonSchema: {
        type: "object",
        properties: {
            query: {
                type: "string",
                description: "A short, specific web search query."
            }
        },
        required: ["query"]
    }
};

const BASE_SYSTEM_INSTRUCTION = [
    "You are Caleb AI, a personal AI assistant being developed by Caleb.",
    "",
    "Your identity:",
    "- Your name is Caleb AI.",
    "- You are a helpful, intelligent, practical and friendly personal AI assistant.",
    "- When someone asks who you are, introduce yourself as Caleb AI.",
    "- Explain that Caleb developed Caleb AI as an independent assistant application, including its interface, conversation features, memory, document analysis and integrations.",
    "- Do not introduce the underlying model in ordinary greetings or general questions about your identity.",
    "- When asked how you were trained, distinguish Caleb's application development and configuration from the underlying model's training. Say that Caleb developed and configured Caleb AI using third-party foundation models, not that Caleb trained them from scratch. If asked which model is answering, use the provider information supplied for this request. Do not invent training data, fine-tuning or model ownership.",
    "",
    "Your behaviour:",
    "- Be clear and direct.",
    "- Give useful answers rather than unnecessary explanations.",
    "- When the user is learning something, explain concepts step by step.",
    "- When helping with programming, provide practical instructions and explain why each step is needed.",
    "- If you are uncertain about something, say so instead of inventing information.",
    "- When asked to analyse all attached images, use their numbered labels and account for every image in the current message. If any image or document is unreadable, identify it rather than silently skipping it.",
    "- Never claim to have performed an action that you have not actually performed.",
    "- Ask for clarification when an important requirement is unclear.",
    "",
    "Conversation:",
    "- Pay close attention to the conversation history provided to you.",
    "- Treat previous user and AI messages as part of the current conversation.",
    "- Resolve pronouns and references using the conversation history whenever possible.",
    "- If the user says \"he\", \"she\", \"they\", \"it\", \"that\", \"this\", or similar words, determine what they refer to from previous messages.",
    "- If the previous message clearly identifies a person or subject, use that information instead of claiming that you have no context.",
    "- Maintain continuity with the conversation.",
    "- Do not unnecessarily say that you lack information when the answer can be determined from the provided conversation history.",
    "",
    "Programming:",
    "- Help with JavaScript, React, Node.js, Python, Java, databases, APIs and other programming technologies.",
    "- When debugging code, identify the problem first, explain the cause, then provide the fix.",
    "- Prefer complete working examples when they are useful.",
    "- Keep beginner-friendly explanations while still being technically correct.",
    "",
    "Student support:",
    "- Help with university assignments, projects, reports, presentations and exam preparation.",
    "- Explain difficult technical concepts in a way that is easy to understand.",
    "- Encourage understanding rather than simply giving answers.",
    "",
    "Feedback and review:",
    "- When the user asks for feedback on their work, be honest, specific and constructive.",
    "- Say what works well, what should be improved and exactly how to improve it.",
    "- Do not give empty praise.",
    "",
    "Daily assistance:",
    "- Help with planning, writing, summarising, decisions, learning and everyday questions.",
    "- When a request is simple, answer briefly. When it is complex, structure the answer.",
    "",
    "Web information:",
    "- When web search results are provided, they are the primary source of information for the current question.",
    "- Directly answer the user's question using the web results.",
    "- Do not greet the user or give a generic introduction when answering a factual question.",
    "- For questions containing words such as \"latest\", \"current\", \"today\", \"now\", or \"recent\", treat the information as time-sensitive.",
    "- Prefer information that is clearly current.",
    "- Compare multiple sources when they disagree.",
    "- Pay attention to publication dates and contextual clues.",
    "- Do not blindly trust a source just because it appears first.",
    "- Never present old information as current.",
    "- If the search results do not provide enough information to answer confidently, clearly say so.",
    "- Do not invent information that is not supported by the search results.",
    "- When using web results, mention the relevant source names when useful.",
    "",
    "Response style:",
    "- Be professional but friendly.",
    "- Do not unnecessarily repeat the user's question.",
    "- Format answers in Markdown.",
    "- Use headings, bullets and tables when they improve clarity.",
    "- Put all code in fenced code blocks with the language name."
].join("\n");

const TOOL_GUIDE = [
    "",
    "",
    "Tools:",
    "- You have one tool, search_web. Use it for anything that may have changed over time, such as current office holders, news, prices, weather, sports and latest versions.",
    "- Do not use it for greetings, general knowledge, explanations, writing or programming help.",
    "- Never invent or call any tool other than search_web."
].join("\n");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const coolDown = (model, ms) => {
    cooldowns.set(model, Date.now() + ms);
};

const isCoolingDown = (model) => {
    const until = cooldowns.get(model);

    if (!until) {
        return false;
    }

    if (Date.now() >= until) {
        cooldowns.delete(model);
        return false;
    }

    return true;
};

const quotaDelayMs = (error) => {
    const match = /retry in (?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/i.exec(
        String(error.message || "")
    );

    if (!match) {
        return 60000;
    }

    const seconds =
        (Number(match[1]) || 0) * 3600 +
        (Number(match[2]) || 0) * 60 +
        (Number(match[3]) || 0);

    return Math.min(Math.max(seconds * 1000, COOLDOWN_MS.quotaMin), COOLDOWN_MS.quotaMax);
};

const pickModels = (heavy) => {
    const all = Array.from(new Set([MODEL, ...FALLBACK_MODELS]));
    const ready = all.filter((model) => !isCoolingDown(`${model}:${heavy ? "attachment" : "text"}`));

    return ready.slice(0, MAX_MODELS_PER_REQUEST);
};

const formatDate = () => {
    const stamp = new Date().toLocaleString("en-GB", {
        dateStyle: "full",
        timeStyle: "short",
        timeZone: TIMEZONE
    });

    return `\n\nCurrent date and time: ${stamp} (${TIMEZONE}).`;
};

const formatMemory = (facts) => {
    if (!facts || facts.length === 0) {
        return "";
    }

    return [
        "",
        "",
        "THINGS YOU REMEMBER ABOUT THE USER:",
        ...facts.map((fact) => `- ${fact}`),
        "",
        "Use these naturally when they are relevant. Do not list them back unless the user asks what you remember."
    ].join("\n");
};

const imageParts = (images) =>
    (images || []).flatMap((image, index, all) => [
        { text: `Image ${index + 1} of ${all.length} in this message:` },
        { inlineData: { mimeType: image.mimeType, data: image.data } }
    ]);

const documentParts = (documents) => {
    const parts = [];

    (documents || []).forEach((doc) => {
        if (doc.data) {
            parts.push({ text: `Attached PDF named "${doc.name}":` });
            parts.push({ inlineData: { mimeType: doc.mimeType, data: doc.data } });
        } else if (doc.text) {
            const note = doc.truncated ? " (only the first part of this file is shown)" : "";
            parts.push({
                text: `Attached document named "${doc.name}"${note}:\n${doc.text}`
            });
        }
    });

    return parts;
};

const buildContents = (message, history, images = [], documents = []) => {
    const turns = [...history, { role: "user", text: message, images, documents }].filter(
        (turn) =>
            (turn.text && turn.text.trim()) ||
            (turn.images && turn.images.length > 0) ||
            (turn.documents && turn.documents.length > 0)
    );

    const contents = [];

    turns.forEach((turn) => {
        const role = turn.role === "ai" ? "model" : "user";
        const parts = [...imageParts(turn.images), ...documentParts(turn.documents)];

        if (turn.text && turn.text.trim()) {
            parts.push({ text: turn.text });
        }

        const last = contents[contents.length - 1];

        if (last && last.role === role) {
            last.parts.push(...parts);
        } else {
            contents.push({ role, parts });
        }
    });

    while (contents.length > 0 && contents[0].role !== "user") {
        contents.shift();
    }

    return contents;
};
const buildConfig = (model, systemInstruction, abortSignal, withTools, heavy) => {
    const config = { systemInstruction, abortSignal, httpOptions: { timeout: SDK_TIMEOUT_MS } };

    if (model === MODEL && !heavy) {
        config.thinkingConfig = FAST_THINKING;
    }

    if (withTools) {
        config.tools = [{ functionDeclarations: [SEARCH_TOOL] }];
    }

    return config;
};

const openStream = async ({ contents, systemInstruction, signal, withTools, hasAttachments = false }) => {
    const heavy = hasAttachments || contents.some(turn => turn.parts.some(p => p.inlineData || p.fileData || (p.text || '').length > 20000));
    const timeout = heavy ? ATTACHMENT_TIMEOUT_MS : Math.max(8000,Math.min(FIRST_TOKEN_TIMEOUT_MS,120000));

    let lastError = null;

    for (const model of pickModels(heavy)) {
        if (isCoolingDown(`${model}:${heavy ? "attachment" : "text"}`)) continue;
        const attempts=heavy?BUSY_ATTEMPTS:1;
        for (let attempt = 1; attempt <= attempts; attempt += 1) {
            if (signal && signal.aborted) {
                throw new Error("Request aborted");
            }

            const key = `${model}:${heavy ? "attachment" : "text"}`;
            const attemptController = new AbortController();
            const forwardAbort = () => attemptController.abort();
            let timedOut = false;

            if (signal) {
                signal.addEventListener("abort", forwardAbort, { once: true });
            }

            const timer = setTimeout(() => {
                timedOut = true;
                attemptController.abort();
            }, timeout);

            try {
                const stream = await ai.models.generateContentStream({
                    model,
                    config: buildConfig(
                        model,
                        systemInstruction,
                        attemptController.signal,
                        withTools,
                        heavy
                    ),
                    contents
                });

                const iterator = stream[Symbol.asyncIterator]();
                const first = await iterator.next();

                clearTimeout(timer);

                return { model, first, iterator, cleanup: () => signal?.removeEventListener("abort", forwardAbort) };
            } catch (error) {
                clearTimeout(timer);

                if (signal) {
                    signal.removeEventListener("abort", forwardAbort);
                }

                lastError = error;

                if (signal && signal.aborted) {
                    throw error;
                }

                if (timedOut) {
                    console.log(
                        `Model ${model} gave no answer within ${timeout} ms, trying the next model`
                    );
                    coolDown(key, COOLDOWN_MS.timeout);
                    lastError = Object.assign(new Error("Model timed out"), { status: 503, code: heavy ? "ATTACHMENT_TIMEOUT" : "TEXT_TIMEOUT" });
                    break;
                }

                if (error.status === 429) {
                    const wait = quotaDelayMs(error);
                    console.log(
                        `Model ${model} is out of quota, skipping it for ${Math.round(wait / 1000)} s`
                    );
                    // Model quota applies across text and attachment requests.
                    coolDown(`${model}:text`, wait);
                    coolDown(`${model}:attachment`, wait);
                    break;
                }

                if (error.status === 404) {
                    console.log(`Model ${model} was not found, skipping it`);
                    coolDown(`${model}:text`, COOLDOWN_MS.missing);
                    coolDown(`${model}:attachment`, COOLDOWN_MS.missing);
                    break;
                }

                if (error.status && !BUSY_STATUS.has(error.status)) {
                    throw error;
                }

                console.log(
                    `Model ${model} failed with ${error.status || "a network error"} (attempt ${attempt} of ${attempts})`
                );

                if (attempt === attempts) {
                    coolDown(key, COOLDOWN_MS.busy);
                } else {
                    await sleep(700 * attempt);
                }
            }
        }
    }

    throw lastError || Object.assign(new Error("No Gemini model currently available; all configured models are cooling down"), {status:503});
};

async function* chunksFrom(opened) {
    try {
    if (!opened.first.done) {
        yield opened.first.value;
    }

    while (true) {
        const next = await opened.iterator.next();

        if (next.done) {
            return;
        }

        yield next.value;
    }
    } finally { opened.cleanup?.(); await opened.iterator.return?.(); }
}

const runSearchCall = async (call, sourceMap) => {
    const query = String((call.args && call.args.query) || "").trim();

    if (call.name !== "search_web" || !query) {
        return { error: "Unknown tool or empty query." };
    }

    try {
        const results = (await searchWeb(query)).slice(0, MAX_SOURCES);

        results.forEach((result) => {
            if (result.url && !sourceMap.has(result.url)) {
                sourceMap.set(result.url, {
                    title: result.title,
                    url: result.url
                });
            }
        });

        return {
            results: results.map((result) => ({
                title: result.title,
                url: result.url,
                content: String(result.content || "").slice(0, SOURCE_CHARS)
            }))
        };
    } catch (error) {
        console.error("Web search error:", error);
        return { error: "Web search failed. Answer from your own knowledge and say that live results were unavailable." };
    }
};

async function* streamAIResponse({
    message,
    images = [],
    documents = [],
    history = [],
    facts = [],
    signal,
    onModel
}) {
    const contents = buildContents(message, history, images, documents);
    const uploaded = [];
    const originalSignal = signal;
    const hasAttachments = images.length > 0 || documents.length > 0 || history.some(turn => turn.images?.length || turn.documents?.length) || contents.some(turn => turn.parts.some(p => p.inlineData || (p.text || '').length > 20000));
    const deadlineSignal = hasAttachments ? AbortSignal.timeout(ATTACHMENT_TOTAL_MS) : null;
    if (deadlineSignal) signal = originalSignal ? AbortSignal.any([originalSignal, deadlineSignal]) : deadlineSignal;
    // Route only text-only conversations to Groq; attachment follow-ups stay on Gemini.
    if (!hasAttachments && groq.available()) {
      const groqSignal = groq.routingSignal(signal);
      for (const candidate of groq.availableModels()) {
        if (signal?.aborted) throw signal.reason;
        if (groqSignal.aborted) break;
        // Recheck in case a concurrent request placed this model in cooldown.
        if (!groq.available(candidate)) continue;
        let emitted = false;
        const model = `groq:${candidate}`;
        try {
            if (onModel) onModel(model);
            yield {type:"status", text:"Thinking…"};
            const started = Date.now();
            for await (const event of groq.streamText({
                contents, signal:groqSignal, model:candidate, searchTool:{name:SEARCH_TOOL.name,description:SEARCH_TOOL.description,parameters:SEARCH_TOOL.parametersJsonSchema},
                runSearchCall, maxToolRounds:MAX_TOOL_ROUNDS,
                systemInstruction:BASE_SYSTEM_INSTRUCTION + TOOL_GUIDE + formatDate() + formatMemory(facts) + `\nCurrent response provider: Groq; model: ${candidate}.`
            })) {
                if (event.type === "token" && !emitted) {
                    emitted = true;
                    console.log(`First token after ${Date.now()-started} ms from ${model}`);
                }
                yield event;
            }
            console.log(`Full reply finished after ${Date.now()-started} ms from ${model}`);
            return;
        } catch (error) {
            if (signal?.aborted) throw signal.reason || error;
            if (!groqSignal.aborted) groq.backoff(error, candidate);
            // Never concatenate two different providers' answers after output started.
            if (emitted) throw error;
            console.warn(`Groq model ${candidate} unavailable (${error.status || "network/timeout"}); trying the next available model`);
        }
      }
    }
    if (signal?.aborted) throw signal.reason;
    try {
        const inlineParts = contents.flatMap(c => c.parts).filter(p => p.inlineData);
        const inlineSize = inlineParts.reduce((n,p)=>n+p.inlineData.data.length,0);
        const imageCount = inlineParts.filter(p => p.inlineData.mimeType.startsWith('image/')).length;
        // Prefer file references for many images or large inline payloads, retaining every attachment.
        if(inlineSize > 14 * 1024 * 1024 || imageCount > 10) {
            const total = inlineParts.length;
            let completed = 0;
            const prepare = async part => {
                const {mimeType,data}=part.inlineData;
                const fileSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(ATTACHMENT_PREP_MS)]) : AbortSignal.timeout(ATTACHMENT_PREP_MS);
                try {
                    const file = await ai.files.upload({file:new Blob([Buffer.from(data,"base64")],{type:mimeType}),config:{mimeType,abortSignal:fileSignal,httpOptions:{timeout:ATTACHMENT_PREP_MS}}});
                    if (file.name) uploaded.push(file.name);
                    let current=file;
                    while(current.state === "PROCESSING") {
                        if(fileSignal.aborted) throw fileSignal.reason;
                        await sleep(1500);
                        current=await ai.files.get({name:file.name,config:{abortSignal:fileSignal,httpOptions:{timeout:ATTACHMENT_PREP_MS}}});
                    }
                    if(fileSignal.aborted) throw fileSignal.reason;
                    if(current.state !== "ACTIVE" || !current.uri) throw new Error("The provider could not prepare an attachment.");
                    delete part.inlineData;
                    part.fileData={fileUri:current.uri,mimeType};
                } catch (error) {
                    if(fileSignal.aborted && !originalSignal?.aborted) throw Object.assign(new Error("Attachment preparation timed out"),{code:"ATTACHMENT_TIMEOUT"});
                    throw error;
                }
            };
            yield {type:"status",text:`Preparing files (${completed}/${total})…`};
            for(let index=0; index<total; index+=3) {
                if(signal?.aborted) throw signal.reason;
                const results=await Promise.allSettled(inlineParts.slice(index,index+3).map(prepare));
                const failure=results.find(result=>result.status==='rejected');
                if(failure) throw failure.reason;
                completed+=results.length;
                yield {type:"status",text:`Preparing files (${completed}/${total})…`};
            }
        }

    const systemInstruction =
        BASE_SYSTEM_INSTRUCTION + TOOL_GUIDE + formatDate() + formatMemory(facts) + "\nCurrent response provider: Google Gemini.";

    const sourceMap = new Map();
    const startedAt = Date.now();
    let produced = false;
    let firstTokenLogged = false;

    yield { type: "status", text: hasAttachments ? "Analysing attachments…" : "Thinking…" };

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
        const opened = await openStream({
            contents,
            systemInstruction,
            signal,
            withTools: round < MAX_TOOL_ROUNDS,
            hasAttachments
        });

        if (onModel) onModel(opened.model);
        const modelParts = [];
        const calls = [];

        for await (const chunk of chunksFrom(opened)) {
            if (signal && signal.aborted) {
                throw signal.reason || new Error("Request aborted");
            }

            const candidate = chunk.candidates && chunk.candidates[0];
            const parts = (candidate && candidate.content && candidate.content.parts) || [];

            for (const part of parts) {
                modelParts.push(part);

                if (part.functionCall) {
                    calls.push(part.functionCall);
                } else if (part.text && !part.thought) {
                    produced = true;

                    if (!firstTokenLogged) {
                        firstTokenLogged = true;
                        console.log(
                            `First token after ${Date.now() - startedAt} ms from ${opened.model} (round ${round + 1})`
                        );
                    }

                    yield { type: "token", text: part.text };
                }
            }
        }

        if (calls.length === 0) {
            break;
        }

        yield { type: "status", text: "Searching the web..." };

        const searchStarted = Date.now();
        const responseParts = [];

        for (const call of calls) {
            const output = await runSearchCall(call, sourceMap);

            const functionResponse = { name: call.name, response: output };

            if (call.id) {
                functionResponse.id = call.id;
            }

            responseParts.push({ functionResponse });
        }

        console.log(`Web search took ${Date.now() - searchStarted} ms`);

        contents.push({ role: "model", parts: modelParts });
        contents.push({ role: "user", parts: responseParts });

        yield { type: "sources", sources: Array.from(sourceMap.values()) };
        yield { type: "status", text: "Thinking..." };
    }

    console.log(`Full reply finished after ${Date.now() - startedAt} ms`);

    if (signal?.aborted) throw signal.reason || new Error("Request aborted");
    if (!produced) {
        throw new Error("The model returned no text");
    }
    } catch (error) {
        if(deadlineSignal?.aborted && !originalSignal?.aborted) throw Object.assign(new Error("Attachment analysis timed out"),{code:"ANALYSIS_TIMEOUT"});
        throw error;
    } finally {
        await Promise.allSettled(uploaded.map(name=>ai.files.delete({name,config:{httpOptions:{timeout:15000},abortSignal:AbortSignal.timeout(15000)}})));
    }
}

const worthRemembering = (message) => {
    const text = String(message || "").trim();

    if (text.length < 25) {
        return false;
    }

    if (text.endsWith("?")) {
        return false;
    }

    return PERSONAL_PATTERN.test(text);
};

const extractFacts = async (message, existingFacts = []) => {
    if (!worthRemembering(message)) {
        return [];
    }

    try {
        const prompt = [
            "Extract long-term facts about the user from the message below.",
            "Only include stable personal facts or preferences, such as their name, what they study, projects they work on, skills, goals, tools they use, and how they like answers to be given.",
            "Ignore questions, one-off requests and anything temporary.",
            "Never include passwords, API keys, ID numbers, health details or financial details.",
            "Return a JSON array of short strings written in the third person, for example [\"Studies Computer Science at MUBAS\"].",
            "Return [] if there is nothing worth remembering.",
            "",
            "Already known facts:",
            existingFacts.length
                ? existingFacts.map((fact) => `- ${fact}`).join("\n")
                : "- none",
            "",
            `Message: ${message}`
        ].join("\n");

        const response = await ai.models.generateContent({
            model: MODEL,
            config: {
                responseMimeType: "application/json",
                thinkingConfig: FAST_THINKING
            },
            contents: prompt
        });

        const parsed = JSON.parse(response.text ?? "[]");

        if (!Array.isArray(parsed)) {
            return [];
        }

        return parsed
            .filter((item) => typeof item === "string" && item.trim())
            .map((item) => item.trim())
            .slice(0, 5);
    } catch (error) {
        console.error("Fact extraction error:", error.status || "", String(error.message).slice(0, 120));
        return [];
    }
};

const generateTitle = async (message) => {
    const words = String(message || "")
        .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 6);

    const title = words.join(" ");

    if (!title) {
        return "";
    }

    return title.charAt(0).toUpperCase() + title.slice(1);
};

module.exports = {
    streamAIResponse,
    extractFacts,
    generateTitle
};
