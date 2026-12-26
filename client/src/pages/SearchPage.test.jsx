import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import { SearchPage } from "./SearchPage";
import {
  AI_DISCLOSURE_ASK,
  AI_SAFETY_WARNING,
} from "../components/feedback/AiSafetyNotices";

function jsonResponse(payload, ok = true) {
  return Promise.resolve({
    ok,
    json: async () => payload,
  });
}

function emptySearchResponse(filters = {}) {
  return {
    results: [],
    total: 0,
    filters,
  };
}

function createEmptySearchFetchMock() {
  return vi.fn((url) => {
    if (url === "/api/search/documents?sort=relevance&limit=25") {
      return jsonResponse(
        emptySearchResponse({
          systems: ["Engine"],
          documentTypes: ["Reference"],
        })
      );
    }

    if (url === "/api/search/symptoms?sort=newest") {
      return jsonResponse(
        emptySearchResponse({
          systems: ["Engine"],
          statuses: ["monitoring"],
        })
      );
    }

    if (url === "/api/search/procedures?sort=newest") {
      return jsonResponse(
        emptySearchResponse({
          systems: ["Engine"],
          difficulties: ["beginner"],
        })
      );
    }

    if (url === "/api/search/notes?sort=newest") {
      return jsonResponse(
        emptySearchResponse({
          noteTypes: ["observation"],
          relatedEntityTypes: ["symptom"],
        })
      );
    }

    if (url === "/api/attachments/all") {
      return jsonResponse({ attachments: [], total: 0 });
    }

    throw new Error(`Unexpected fetch call: ${url}`);
  });
}

function createPendingPromise() {
  return new Promise(() => {});
}

// Wrap the empty-search mock with a populated saved-photo list and an Ask
// responder so the Vision Ask tests can drive the attachment selector.
function createFetchMockWithAttachments(attachments, askResponder) {
  const base = createEmptySearchFetchMock();

  return vi.fn((url, options) => {
    if (url === "/api/attachments/all") {
      return jsonResponse({ attachments, total: attachments.length });
    }

    if (url === "/api/ask") {
      return askResponder(options);
    }

    return base(url, options);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("SearchPage shows the Ask a question panel empty state above document search", async () => {
  const fetchMock = createEmptySearchFetchMock();
  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askHeading = await screen.findByRole("heading", {
    name: "Ask a question",
  });
  const documentsHeading = screen.getByRole("heading", { name: "Search documents" });
  expect(askHeading.compareDocumentPosition(documentsHeading)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING
  );

  const askSection = askHeading.closest("section");
  expect(askSection).not.toBeNull();
  expect(
    within(askSection).getByText("Type a question about your uploaded documents to begin.")
  ).toBeInTheDocument();

  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(
    within(askSection).getByText("Enter a question before asking.")
  ).toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalledWith(
    "/api/ask",
    expect.objectContaining({ method: "POST" })
  );
});

// Asserts against the imported constants from the shared AiSafetyNotices
// module, not literal strings -- this is what actually proves SearchPage is
// still rendering the shared component rather than a copy that happens to read
// the same today. A standalone drift-guard test file that renders both pages
// (AiSafetyNotices.test.jsx) checks the same thing from the other direction;
// this belongs here too so SearchPage's own suite fails on its own if the page
// stops using the shared source.
test("SearchPage renders the shared AI disclosure and safety warning from AiSafetyNotices", async () => {
  const fetchMock = createEmptySearchFetchMock();
  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askHeading = await screen.findByRole("heading", {
    name: "Ask a question",
  });
  const askSection = askHeading.closest("section");

  const warning = within(askSection).getByText(AI_SAFETY_WARNING);
  const disclosure = within(askSection).getByText(AI_DISCLOSURE_ASK);
  expect(warning).toBeInTheDocument();
  expect(disclosure).toBeInTheDocument();

  // Ahead of the question textbox -- the point of the notice is to be read
  // before the owner asks anything.
  const questionField = within(askSection).getByRole("textbox", { name: "Question" });
  expect(warning.compareDocumentPosition(questionField)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING
  );
});

test("SearchPage shows loading state while Ask waits for an answer", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return createPendingPromise();
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  expect(askSection).not.toBeNull();

  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the oil drain plug torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  await waitFor(() => {
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/ask",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: "What is the oil drain plug torque?",
          history: [],
        }),
      })
    );
  });

  expect(
    within(askSection).getByRole("button", { name: "Asking..." })
  ).toBeDisabled();
  expect(within(askSection).getByText("Asking your documents...")).toBeInTheDocument();
});

test("SearchPage shows AI not configured state from Ask response", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the oil drain plug torque?",
        status: "ai_not_configured",
        answer:
          "AI is not configured yet. Set OPENAI_API_KEY in the server environment to enable Ask AI.",
        citations: [],
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  expect(askSection).not.toBeNull();

  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the oil drain plug torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(await within(askSection).findByText("AI not configured")).toBeInTheDocument();
  expect(
    within(askSection).getByText(
      "AI is not configured yet. Set OPENAI_API_KEY in the server environment to enable Ask AI."
    )
  ).toBeInTheDocument();
  expect(within(askSection).queryByText("Sources")).not.toBeInTheDocument();
});

test("SearchPage shows not-found state from Ask response", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the water pump torque?",
        status: "not_found",
        answer: "The uploaded documents do not contain enough information to answer that.",
        citations: [],
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  expect(askSection).not.toBeNull();

  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the water pump torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(await within(askSection).findByText("No answer found")).toBeInTheDocument();
  expect(
    within(askSection).getByText(
      "The uploaded documents do not contain enough information to answer that."
    )
  ).toBeInTheDocument();
  expect(within(askSection).queryByText("Sources")).not.toBeInTheDocument();
});

test("SearchPage shows retrieved context on a not-found Ask response", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const contextSnippet =
    "Water pump x Timing chain cover 24 241 17 -- torque table row from the engine manual.";
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the water pump torque?",
        status: "not_found",
        answer: "The uploaded documents do not contain enough information to answer that.",
        // citations stays [] exactly as before; the passages arrive alongside it.
        citations: [],
        retrievedContext: [
          {
            documentId: 12,
            documentTitle: "Engine Mechanical Torque Specifications",
            originalFilename: "engine-torque.pdf",
            pageNumber: 3,
            chunkIndex: 0,
            snippet: contextSnippet,
          },
        ],
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  expect(askSection).not.toBeNull();

  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the water pump torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(await within(askSection).findByText("No answer found")).toBeInTheDocument();

  // The recovered evidence is shown...
  expect(
    within(askSection).getByRole("heading", {
      name: "Retrieved context (may include passages the answer did not use)",
    })
  ).toBeInTheDocument();
  expect(within(askSection).getByText(contextSnippet)).toBeInTheDocument();
  expect(
    within(askSection).getByText("Engine Mechanical Torque Specifications, page 3")
  ).toBeInTheDocument();

  // ...but never as a sourced answer.
  expect(within(askSection).queryByText("Sources")).not.toBeInTheDocument();
});

test("SearchPage labels a legacy answer as unverified and never document-backed", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the oil filter cap torque?",
        // Old servers called this answered and put every retrieved passage in
        // citations. The current UI must downgrade that shape on its own.
        status: "answered",
        answer: "The oil filter cap torque is 27 ft-lb.",
        citations: [
          {
            documentId: 7,
            documentTitle: "Oil Manual",
            originalFilename: "oil.pdf",
            pageNumber: 1,
            chunkIndex: 0,
            snippet: "The oil drain plug torque is 27 ft-lb.",
          },
        ],
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);
  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the oil filter cap torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(
    await within(askSection).findByText("Unverified AI answer — not document-backed")
  ).toBeInTheDocument();
  expect(within(askSection).getByText("The oil filter cap torque is 27 ft-lb.")).toBeInTheDocument();
  expect(within(askSection).queryByText("From your documents")).not.toBeInTheDocument();
  expect(within(askSection).queryByText("Sources")).not.toBeInTheDocument();
});

test("SearchPage omits retrieved context when the response has none", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the water pump torque?",
        status: "not_found",
        answer: "The uploaded documents do not contain enough information to answer that.",
        citations: [],
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");

  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the water pump torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(await within(askSection).findByText("No answer found")).toBeInTheDocument();
  expect(
    within(askSection).queryByText(/Retrieved context/)
  ).not.toBeInTheDocument();
});

test("SearchPage renders evidence-contract channels as distinct blocks", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the oil drain plug torque?",
        status: "partial",
        answer: "UNSUPPORTED RAW ANSWER: use 99 Nm.",
        citations: [
          {
            documentId: 7,
            documentTitle: "Oil Manual",
            originalFilename: "oil.pdf",
            pageNumber: 1,
            chunkIndex: 0,
            snippet: "Torque : 37 Nm (377 kgf-cm, 27 ft-lbf)",
          },
        ],
        evidence: {
          documentSupported: [
            {
              claim: "The oil drain plug torque is 37 Nm.",
              evidenceQuote: "Torque : 37 Nm (377 kgf-cm, 27 ft-lbf)",
              documentId: 7,
              documentTitle: "Oil Manual",
              pageNumber: 1,
              chunkIndex: 0,
            },
          ],
          generalGuidance: ["Let the engine cool before draining the oil."],
          gaps: ["The filter torque is not covered."],
        },
        retrievedContext: [
          {
            documentId: 99,
            documentTitle: "Unused Manual",
            pageNumber: 8,
            chunkIndex: 3,
            snippet: "UNUSED PASSAGE",
          },
        ],
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");

  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the oil drain plug torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  // Document-supported claims, with the quote shown so the owner can check it.
  const supportedHeading = await within(askSection).findByRole("heading", {
    name: "From your documents",
  });
  const supportedBlock = supportedHeading.closest("section");
  expect(
    within(supportedBlock).getByText("The oil drain plug torque is 37 Nm.")
  ).toBeInTheDocument();
  expect(
    within(supportedBlock).getByText(/Torque : 37 Nm \(377 kgf-cm, 27 ft-lbf\)/)
  ).toBeInTheDocument();

  // General guidance is a visually separate, explicitly labeled channel.
  const guidanceHeading = within(askSection).getByRole("heading", {
    name: "General guidance — not from your documents",
  });
  const guidanceBlock = guidanceHeading.closest("section");
  expect(
    within(guidanceBlock).getByText("Let the engine cool before draining the oil.")
  ).toBeInTheDocument();
  expect(
    within(supportedBlock).queryByText("Let the engine cool before draining the oil.")
  ).not.toBeInTheDocument();

  // Gaps are shown rather than hidden.
  expect(
    within(askSection).getByRole("heading", { name: "Not covered by your documents" })
  ).toBeInTheDocument();
  expect(within(askSection).getByText("The filter torque is not covered.")).toBeInTheDocument();
  expect(within(askSection).queryByText(/UNSUPPORTED RAW ANSWER/)).not.toBeInTheDocument();
  expect(within(askSection).queryByText("UNUSED PASSAGE")).not.toBeInTheDocument();
});

test("SearchPage states the limits of verification beside the verified claims", async () => {
  // The verification boundary — quote presence and lexical subject agreement, not
  // that the claim follows from its quote — was documented for developers only.
  // The person acting on the answer is the one who needs it.
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the oil drain plug torque?",
        status: "answered",
        answer: "",
        citations: [
          {
            documentId: 7,
            documentTitle: "Oil Manual",
            originalFilename: "oil.pdf",
            pageNumber: 1,
            chunkIndex: 0,
            snippet: "Torque : 37 Nm (377 kgf-cm, 27 ft-lbf)",
          },
        ],
        evidence: {
          documentSupported: [
            {
              claim: "The oil drain plug torque is 37 Nm.",
              evidenceQuote: "Torque : 37 Nm (377 kgf-cm, 27 ft-lbf)",
              documentId: 7,
              documentTitle: "Oil Manual",
              pageNumber: 1,
              chunkIndex: 0,
            },
          ],
          generalGuidance: [],
          gaps: [],
        },
        retrievedContext: [],
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");

  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the oil drain plug torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  const supportedBlock = (
    await within(askSection).findByRole("heading", { name: "From your documents" })
  ).closest("section");

  // What the check proves for every claim: the quote is really in the document.
  expect(
    within(supportedBlock).getByText(
      /Checked automatically: the quote appears in the named document/
    )
  ).toBeInTheDocument();

  // What it proves only sometimes. The number and part-name comparison runs on
  // the specification shapes the parser recognizes, not on every claim, so the
  // notice must say so rather than promise it for all of them.
  expect(
    within(supportedBlock).getByText(/For supported specification formats/)
  ).toBeInTheDocument();
  expect(
    within(supportedBlock).getByText(/common part wording are also compared with that quote/)
  ).toBeInTheDocument();
  expect(
    within(supportedBlock).queryByText(/each quote really appears/)
  ).not.toBeInTheDocument();

  // What it does not prove — the part a confident-looking answer hides.
  expect(within(supportedBlock).getByText(/Not checked/)).toBeInTheDocument();
  expect(
    within(supportedBlock).getByText(
      /whether the claim as a whole follows from its quote or whether the page applies to this car/
    )
  ).toBeInTheDocument();
  expect(
    within(supportedBlock).getByText(/Read the quote before relying on it/)
  ).toBeInTheDocument();
});

test("SearchPage keeps distinct evidence quotes from the same source chunk", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "How do I reinstall the oil drain plug?",
        status: "answered",
        answer: "RAW STRUCTURED ANSWER IS NOT RENDERED",
        citations: [
          {
            documentId: 7,
            documentTitle: "Oil Manual",
            originalFilename: "oil.pdf",
            pageNumber: 1,
            chunkIndex: 0,
            snippet: "Clean and install the oil drain plug with a new gasket.",
          },
          {
            documentId: 7,
            documentTitle: "Oil Manual",
            originalFilename: "oil.pdf",
            pageNumber: 1,
            chunkIndex: 0,
            snippet: "Torque : 37 Nm (377 kgf-cm, 27 ft-lbf)",
          },
        ],
        evidence: {
          documentSupported: [
            {
              claim: "Install the oil drain plug with a new gasket.",
              evidenceQuote: "Clean and install the oil drain plug with a new gasket.",
              documentId: 7,
              documentTitle: "Oil Manual",
              pageNumber: 1,
              chunkIndex: 0,
            },
            {
              claim: "The oil drain plug torque is 37 Nm.",
              evidenceQuote: "Torque : 37 Nm (377 kgf-cm, 27 ft-lbf)",
              documentId: 7,
              documentTitle: "Oil Manual",
              pageNumber: 1,
              chunkIndex: 0,
            },
          ],
          generalGuidance: [],
          gaps: [],
        },
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);
  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "How do I reinstall the oil drain plug?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(
    await within(askSection).findByText("Install the oil drain plug with a new gasket.")
  ).toBeInTheDocument();
  expect(
    within(askSection).getByText("The oil drain plug torque is 37 Nm.")
  ).toBeInTheDocument();
  expect(
    within(askSection).getAllByRole("link", {
      name: "Open Oil Manual at page 1 (PDF opens in a new tab)",
    })
  ).toHaveLength(2);
});

test("SearchPage hides an answered response that has no evidence and no citations", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the oil drain plug torque?",
        status: "answered",
        answer: "UNSUPPORTED ANSWER WITHOUT A SOURCE",
        citations: [],
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");

  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the oil drain plug torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(
    await within(askSection).findByText("Could not answer this question")
  ).toBeInTheDocument();
  expect(
    within(askSection).queryByText("From your documents")
  ).not.toBeInTheDocument();
  expect(
    within(askSection).queryByText("UNSUPPORTED ANSWER WITHOUT A SOURCE")
  ).not.toBeInTheDocument();
});

test("SearchPage hides a response whose API status is missing", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the oil drain plug torque?",
        answer: "UNSUPPORTED ANSWER WITH NO STATUS",
        citations: [
          {
            documentId: 7,
            documentTitle: "Oil Manual",
            originalFilename: "oil.pdf",
            pageNumber: 1,
            chunkIndex: 0,
            snippet: "Torque : 37 Nm (377 kgf-cm, 27 ft-lbf)",
          },
        ],
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);
  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the oil drain plug torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(
    await within(askSection).findByText("Could not answer this question")
  ).toBeInTheDocument();
  expect(
    within(askSection).queryByText("UNSUPPORTED ANSWER WITH NO STATUS")
  ).not.toBeInTheDocument();
});

test("SearchPage hides a document-supported claim whose source does not match a citation", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the oil drain plug torque?",
        status: "answered",
        answer: "UNSUPPORTED MISMATCHED ANSWER",
        citations: [
          {
            documentId: 8,
            documentTitle: "Different Manual",
            originalFilename: "different.pdf",
            pageNumber: 4,
            chunkIndex: 2,
            snippet: "A different passage.",
          },
        ],
        evidence: {
          documentSupported: [
            {
              claim: "The oil drain plug torque is 54 Nm.",
              evidenceQuote: "Torque is 54 Nm.",
              documentId: 7,
              documentTitle: "Oil Manual",
              pageNumber: 1,
              chunkIndex: 0,
            },
          ],
          generalGuidance: [],
          gaps: [],
        },
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);
  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the oil drain plug torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(
    await within(askSection).findByText("Could not answer this question")
  ).toBeInTheDocument();
  expect(within(askSection).queryByText("From your documents")).not.toBeInTheDocument();
  expect(within(askSection).queryByText(/54 Nm/)).not.toBeInTheDocument();
});

test("SearchPage hides a document-supported claim whose quote does not match its citation", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the oil drain plug torque?",
        status: "answered",
        answer: "UNSUPPORTED SAME-SOURCE ANSWER",
        citations: [
          {
            documentId: 7,
            documentTitle: "Oil Manual",
            originalFilename: "oil.pdf",
            pageNumber: 1,
            chunkIndex: 0,
            snippet: "Torque : 37 Nm",
          },
        ],
        evidence: {
          documentSupported: [
            {
              claim: "The oil drain plug torque is 54 Nm.",
              evidenceQuote: "Torque is 54 Nm.",
              documentId: 7,
              documentTitle: "Oil Manual",
              pageNumber: 1,
              chunkIndex: 0,
            },
          ],
          generalGuidance: [],
          gaps: [],
        },
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);
  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the oil drain plug torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(
    await within(askSection).findByText("Could not answer this question")
  ).toBeInTheDocument();
  expect(within(askSection).queryByText("From your documents")).not.toBeInTheDocument();
  expect(within(askSection).queryByText(/54 Nm/)).not.toBeInTheDocument();
});

test("SearchPage rejects matching passages whose server evidence identifiers disagree", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const quote = "The oil drain plug torque is 27 ft-lb.";
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the oil drain plug torque?",
        status: "answered",
        answer: "UNSUPPORTED EVIDENCE-ID MISMATCH",
        citations: [
          {
            evidenceId: "ask_ev_v1_aaaaaaaaaaaaaaaaaaaaaaaa",
            documentId: 7,
            documentTitle: "Oil Manual",
            originalFilename: "oil.pdf",
            pageNumber: 1,
            chunkIndex: 0,
            snippet: quote,
          },
        ],
        evidence: {
          documentSupported: [
            {
              evidenceId: "ask_ev_v1_bbbbbbbbbbbbbbbbbbbbbbbb",
              claim: "The oil drain plug torque is 27 ft-lb.",
              evidenceQuote: quote,
              documentId: 7,
              documentTitle: "Oil Manual",
              pageNumber: 1,
              chunkIndex: 0,
            },
          ],
          generalGuidance: [],
          gaps: [],
        },
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);
  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the oil drain plug torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(await within(askSection).findByText("Could not answer this question")).toBeInTheDocument();
  expect(within(askSection).queryByText("From your documents")).not.toBeInTheDocument();
  expect(within(askSection).queryByText(/27 ft-lb/)).not.toBeInTheDocument();
});

test("SearchPage rejects a long evidence quote that only matches the citation preview", async () => {
  const sharedPrefix = "Verified manual passage ".repeat(11).slice(0, 217);
  const fabricatedQuote = `${sharedPrefix} fabricated instruction after the preview.`;
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What should I do next?",
        status: "answered",
        answer: "UNSUPPORTED LONG-QUOTE ANSWER",
        citations: [
          {
            documentId: 7,
            documentTitle: "Oil Manual",
            originalFilename: "oil.pdf",
            pageNumber: 1,
            chunkIndex: 0,
            snippet: `${sharedPrefix}...`,
          },
        ],
        evidence: {
          documentSupported: [
            {
              claim: "Follow the fabricated instruction after the preview.",
              evidenceQuote: fabricatedQuote,
              documentId: 7,
              documentTitle: "Oil Manual",
              pageNumber: 1,
              chunkIndex: 0,
            },
          ],
          generalGuidance: [],
          gaps: [],
        },
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);
  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What should I do next?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(
    await within(askSection).findByText("Could not answer this question")
  ).toBeInTheDocument();
  expect(within(askSection).queryByText("From your documents")).not.toBeInTheDocument();
  expect(within(askSection).queryByText(/fabricated instruction/)).not.toBeInTheDocument();
});

test("SearchPage rejects boolean document, page, and chunk identifiers", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the oil drain plug torque?",
        status: "answered",
        answer: "UNSUPPORTED BOOLEAN-ID ANSWER",
        citations: [
          {
            documentId: true,
            documentTitle: "Oil Manual",
            originalFilename: "oil.pdf",
            pageNumber: true,
            chunkIndex: false,
            snippet: "Torque : 37 Nm",
          },
        ],
        evidence: {
          documentSupported: [
            {
              claim: "The oil drain plug torque is 37 Nm.",
              evidenceQuote: "Torque : 37 Nm",
              documentId: true,
              documentTitle: "Oil Manual",
              pageNumber: true,
              chunkIndex: false,
            },
          ],
          generalGuidance: [],
          gaps: [],
        },
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);
  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the oil drain plug torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(
    await within(askSection).findByText("Could not answer this question")
  ).toBeInTheDocument();
  expect(within(askSection).queryByText("From your documents")).not.toBeInTheDocument();
  expect(within(askSection).queryByText(/37 Nm/)).not.toBeInTheDocument();
});

test("SearchPage renders duplicate citation identities only once", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const citation = {
    documentId: 42,
    documentTitle: "Oil Manual",
    originalFilename: "oil.pdf",
    pageNumber: 3,
    chunkIndex: 0,
    snippet: "Oil drain plug torque is 27 ft-lb.",
  };
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the oil drain plug torque?",
        status: "answered",
        answer: "The oil drain plug torque is 27 ft-lb.",
        citations: [citation, { ...citation }],
        evidence: {
          documentSupported: [
            {
              claim: "The oil drain plug torque is 27 ft-lb.",
              evidenceQuote: citation.snippet,
              documentId: citation.documentId,
              documentTitle: citation.documentTitle,
              pageNumber: citation.pageNumber,
              chunkIndex: citation.chunkIndex,
            },
          ],
          generalGuidance: [],
          gaps: [],
        },
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);
  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the oil drain plug torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(
    await within(askSection).findByText("The oil drain plug torque is 27 ft-lb.")
  ).toBeInTheDocument();
  // The duplicate collapses to one card, and that card's action still points at
  // the single correct source page.
  const deduplicatedLinks = within(askSection).getAllByRole("link", {
    name: "Open Oil Manual at page 3 (PDF opens in a new tab)",
  });
  expect(deduplicatedLinks).toHaveLength(1);
  expect(deduplicatedLinks[0]).toHaveAttribute("href", "/api/documents/42/file#page=3");
});

test("SearchPage shows an answered Ask response with clickable citation cards", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const citationSnippet =
    "oil drain plug torque is 27 ft-lb and should be confirmed with a torque wrench.";
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({
        question: "What is the oil drain plug torque?",
        status: "answered",
        answer: "The oil drain plug torque is 27 ft-lb.",
        citations: [
          {
            documentId: 42,
            documentTitle: "Fake Torque Guide",
            originalFilename: "fake-torque-guide.pdf",
            pageNumber: 3,
            chunkIndex: 0,
            snippet: citationSnippet,
          },
        ],
        evidence: {
          documentSupported: [
            {
              claim: "The oil drain plug torque is 27 ft-lb.",
              evidenceQuote: citationSnippet,
              documentId: 42,
              documentTitle: "Fake Torque Guide",
              pageNumber: 3,
              chunkIndex: 0,
            },
          ],
          generalGuidance: [],
          gaps: [],
        },
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  expect(askSection).not.toBeNull();

  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the oil drain plug torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(await within(askSection).findByText("From your documents")).toBeInTheDocument();
  expect(
    within(askSection).getByText("The oil drain plug torque is 27 ft-lb.")
  ).toBeInTheDocument();
  expect(within(askSection).getByText("Sources")).toBeInTheDocument();

  const citationCard = within(askSection)
    .getByText("Fake Torque Guide")
    .closest("article");
  expect(citationCard).not.toBeNull();
  expect(within(citationCard).getByText("Page 3")).toBeInTheDocument();
  expect(within(citationCard).getByText(citationSnippet)).toBeInTheDocument();

  // The source action is what makes "check the source" possible: it opens the
  // stored PDF at the cited page in a new tab, keeping the Ask thread intact.
  const citationLink = within(citationCard).getByRole("link", {
    name: "Open Fake Torque Guide at page 3 (PDF opens in a new tab)",
  });
  expect(citationLink).toHaveTextContent("Open cited page");
  expect(citationLink).toHaveAttribute("href", "/api/documents/42/file#page=3");
  expect(citationLink).toHaveAttribute("target", "_blank");
  expect(citationLink).toHaveAttribute("rel", "noopener noreferrer");
  // An anchor with an href is reachable and activatable by keyboard without any
  // extra handling; assert it really is one rather than a click-only div.
  expect(citationLink.tagName).toBe("A");
  citationLink.focus();
  expect(document.activeElement).toBe(citationLink);
});

test("SearchPage keeps an Ask chat thread and sends prior messages as follow-up history", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const askBodies = [];
  const frontSnippet =
    "Front brake caliper mounting bolt torque is 34 N*m (350 kgf*cm, 25 ft*lbf).";
  const rearSnippet =
    "Rear brake caliper mounting bolt torque is 34 N*m (350 kgf*cm, 25 ft*lbf).";

  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      const body = JSON.parse(options.body);
      askBodies.push(body);

      if (askBodies.length === 1) {
        return jsonResponse({
          question: body.question,
          standaloneQuestion: "What is the front brake caliper mounting bolt torque?",
          status: "answered",
          answer: "The front brake caliper mounting bolt torque is 34 N*m.",
          citations: [
            {
              documentId: 50,
              documentTitle: "Front Brake Manual",
              originalFilename: "front-brake-manual.pdf",
              pageNumber: 4,
              chunkIndex: 0,
              snippet: frontSnippet,
            },
          ],
          evidence: {
            documentSupported: [
              {
                claim: "The front brake caliper mounting bolt torque is 34 N*m.",
                evidenceQuote: frontSnippet,
                documentId: 50,
                documentTitle: "Front Brake Manual",
                pageNumber: 4,
                chunkIndex: 0,
              },
            ],
            generalGuidance: [],
            gaps: [],
          },
        });
      }

      return jsonResponse({
        question: body.question,
        standaloneQuestion: "What is the rear brake caliper mounting bolt torque?",
        status: "answered",
        answer: "The rear brake caliper mounting bolt torque is 34 N*m.",
        citations: [
          {
            documentId: 51,
            documentTitle: "Rear Brake Manual",
            originalFilename: "rear-brake-manual.pdf",
            pageNumber: 7,
            chunkIndex: 0,
            snippet: rearSnippet,
          },
        ],
        evidence: {
          documentSupported: [
            {
              claim: "The rear brake caliper mounting bolt torque is 34 N*m.",
              evidenceQuote: rearSnippet,
              documentId: 51,
              documentTitle: "Rear Brake Manual",
              pageNumber: 7,
              chunkIndex: 0,
            },
          ],
          generalGuidance: [],
          gaps: [],
        },
      });
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  expect(askSection).not.toBeNull();
  expect(within(askSection).getByText(AI_SAFETY_WARNING)).toBeInTheDocument();

  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the front brake caliper mounting bolt torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(
    await within(askSection).findByText(
      "The front brake caliper mounting bolt torque is 34 N*m."
    )
  ).toBeInTheDocument();
  expect(askBodies[0]).toEqual({
    question: "What is the front brake caliper mounting bolt torque?",
    history: [],
  });
  expect(within(askSection).getAllByText(frontSnippet).length).toBeGreaterThanOrEqual(1);

  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What about the rear ones?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(
    await within(askSection).findByText(
      "The rear brake caliper mounting bolt torque is 34 N*m."
    )
  ).toBeInTheDocument();

  expect(askBodies[1]).toEqual({
    question: "What about the rear ones?",
    history: [
      {
        role: "user",
        content: "What is the front brake caliper mounting bolt torque?",
      },
      {
        role: "assistant",
        content: "The front brake caliper mounting bolt torque is 34 N*m.",
      },
    ],
  });
  expect(
    within(askSection).getByText("What about the rear ones?")
  ).toBeInTheDocument();
  expect(within(askSection).getAllByText(rearSnippet).length).toBeGreaterThanOrEqual(1);
  expect(within(askSection).getAllByText("Sources")).toHaveLength(2);
});

test("SearchPage shows request error state when Ask fails", async () => {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) => {
    if (url === "/api/ask") {
      return jsonResponse({ error: "Ask service failed." }, false);
    }

    return baseSearchFetchMock(url, options);
  });

  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  expect(askSection).not.toBeNull();

  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "Why did the Ask request fail?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  expect(await within(askSection).findByText("Could not answer this question")).toBeInTheDocument();
  expect(within(askSection).getByText("Ask service failed.")).toBeInTheDocument();
  expect(within(askSection).queryByText("Sources")).not.toBeInTheDocument();
});

test("SearchPage's Ask a question panel shows a saved-photo selector from saved attachments", async () => {
  const attachments = [
    { id: 7, caption: "Cracked hose", originalFilename: "hose.jpg", mimeType: "image/jpeg" },
  ];
  const fetchMock = createFetchMockWithAttachments(attachments, () =>
    createPendingPromise()
  );
  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");
  expect(askSection).not.toBeNull();

  const selector = await within(askSection).findByRole("combobox", {
    name: /saved photo/i,
  });
  expect(selector).toBeInTheDocument();
  expect(
    within(askSection).getByRole("option", { name: "Cracked hose" })
  ).toBeInTheDocument();
});

test("SearchPage's Ask a question panel shows a thumbnail after selecting a saved photo", async () => {
  const attachments = [
    { id: 7, caption: "Cracked hose", originalFilename: "hose.jpg", mimeType: "image/jpeg" },
  ];
  const fetchMock = createFetchMockWithAttachments(attachments, () =>
    createPendingPromise()
  );
  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");

  const selector = await within(askSection).findByRole("combobox", {
    name: /saved photo/i,
  });
  fireEvent.change(selector, { target: { value: "7" } });

  const thumb = within(askSection).getByRole("img", { name: /cracked hose/i });
  expect(thumb).toHaveAttribute("src", "/api/attachments/7/file");
});

test("SearchPage's Ask a question panel removes the selected photo", async () => {
  const attachments = [
    { id: 7, caption: "Cracked hose", originalFilename: "hose.jpg", mimeType: "image/jpeg" },
  ];
  const fetchMock = createFetchMockWithAttachments(attachments, () =>
    createPendingPromise()
  );
  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");

  const selector = await within(askSection).findByRole("combobox", {
    name: /saved photo/i,
  });
  fireEvent.change(selector, { target: { value: "7" } });
  expect(
    within(askSection).getByRole("img", { name: /cracked hose/i })
  ).toBeInTheDocument();

  fireEvent.click(within(askSection).getByRole("button", { name: /remove photo/i }));

  expect(
    within(askSection).queryByRole("img", { name: /cracked hose/i })
  ).not.toBeInTheDocument();
  expect(selector.value).toBe("");
});

test("SearchPage Ask request includes attachmentId when a photo is selected", async () => {
  const attachments = [
    { id: 7, caption: "Cracked hose", originalFilename: "hose.jpg", mimeType: "image/jpeg" },
  ];
  const askBodies = [];
  const fetchMock = createFetchMockWithAttachments(attachments, (options) => {
    askBodies.push(JSON.parse(options.body));
    return jsonResponse({
      question: "What is wrong with this hose?",
      status: "answered",
      answer: "The hose shows wear; confirm the spec in the manual.",
      citations: [],
    });
  });
  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");

  fireEvent.change(
    await within(askSection).findByRole("combobox", { name: /saved photo/i }),
    { target: { value: "7" } }
  );
  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is wrong with this hose?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  await waitFor(() => {
    expect(askBodies).toHaveLength(1);
  });
  expect(askBodies[0]).toEqual({
    question: "What is wrong with this hose?",
    history: [],
    attachmentId: 7,
  });
});

test("SearchPage Ask request omits attachmentId when no photo is selected", async () => {
  const attachments = [
    { id: 7, caption: "Cracked hose", originalFilename: "hose.jpg", mimeType: "image/jpeg" },
  ];
  const askBodies = [];
  const fetchMock = createFetchMockWithAttachments(attachments, (options) => {
    askBodies.push(JSON.parse(options.body));
    return jsonResponse({
      question: "What is the oil drain plug torque?",
      status: "answered",
      answer: "The oil drain plug torque is 27 ft-lb.",
      citations: [],
    });
  });
  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");

  // Wait for the selector to load so we know attachments are present but unused.
  await within(askSection).findByRole("combobox", { name: /saved photo/i });
  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: "What is the oil drain plug torque?" },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  await waitFor(() => {
    expect(askBodies).toHaveLength(1);
  });
  expect(askBodies[0]).toEqual({
    question: "What is the oil drain plug torque?",
    history: [],
  });
  expect(askBodies[0]).not.toHaveProperty("attachmentId");
});

test("a slow in-flight search does not overwrite a later Clear", async () => {
  let resolveSlow;
  const slow = new Promise((resolve) => {
    resolveSlow = resolve;
  });

  const slowResult = {
    id: 1,
    title: "SLOW OLD",
    originalFilename: "slow-old.pdf",
    system: "Engine",
    documentType: "Reference",
    source: "Manual",
    pageCount: 1,
    extractionStatus: "completed",
    isFavorite: false,
    snippet: "SLOW OLD",
    snippetField: "Extracted text",
  };

  const fetchMock = vi.fn((url) => {
    // Initial load and Clear both hit the no-query URL and return empty.
    if (url === "/api/search/documents?sort=relevance&limit=25") {
      return jsonResponse(emptySearchResponse({ systems: ["Engine"], documentTypes: ["Reference"] }));
    }
    if (url === "/api/search/documents?q=slow&sort=relevance&limit=25") {
      return slow.then(() => ({
        ok: true,
        json: async () => ({ results: [slowResult], total: 1, filters: {} }),
      }));
    }
    if (url === "/api/search/symptoms?sort=newest") return jsonResponse(emptySearchResponse());
    if (url === "/api/search/procedures?sort=newest") return jsonResponse(emptySearchResponse());
    if (url === "/api/search/notes?sort=newest") return jsonResponse(emptySearchResponse());
    if (url === "/api/attachments/all") return jsonResponse({ attachments: [], total: 0 });
    throw new Error(`Unexpected fetch call: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const documentsSection = (await screen.findByRole("heading", { name: "Search documents" })).closest(
    "section"
  );
  const keyword = within(documentsSection).getByRole("textbox", { name: "Keyword" });

  // Start a slow search, then Clear before it resolves (Clear stays enabled while
  // the Search button is disabled/loading).
  fireEvent.change(keyword, { target: { value: "slow" } });
  fireEvent.click(within(documentsSection).getByRole("button", { name: "Search" }));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith("/api/search/documents?q=slow&sort=relevance&limit=25")
  );

  fireEvent.click(within(documentsSection).getByRole("button", { name: "Clear" }));
  // Clear's reload resolves immediately; wait until it settles (loading cleared).
  await within(documentsSection).findByRole("button", { name: "Search" });

  // Now the older, slower search finally resolves — it must be dropped, not
  // allowed to repopulate results the user just cleared.
  resolveSlow();
  await new Promise((resolve) => setTimeout(resolve, 30));

  expect(within(documentsSection).queryByText("SLOW OLD")).not.toBeInTheDocument();
});

test("SearchPage renders separate search sections for all entity types", async () => {
  const fetchMock = vi.fn((url) => {
    if (url === "/api/search/documents?sort=relevance&limit=25") {
      return jsonResponse({
        results: [],
        total: 0,
        filters: {
          systems: ["Engine"],
          documentTypes: ["Reference"],
        },
      });
    }

    if (url === "/api/search/symptoms?sort=newest") {
      return jsonResponse({
        results: [],
        total: 0,
        filters: {
          systems: ["Engine"],
          statuses: ["monitoring"],
        },
      });
    }

    if (url === "/api/search/procedures?sort=newest") {
      return jsonResponse({
        results: [],
        total: 0,
        filters: {
          systems: ["Engine"],
          difficulties: ["beginner"],
        },
      });
    }

    if (url === "/api/search/notes?sort=newest") {
      return jsonResponse({
        results: [],
        total: 0,
        filters: {
          noteTypes: ["observation"],
          relatedEntityTypes: ["symptom"],
        },
      });
    }

    if (url === "/api/attachments/all") {
      return jsonResponse({ attachments: [], total: 0 });
    }

    throw new Error(`Unexpected fetch call: ${url}`);
  });

  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  expect(await screen.findByRole("heading", { name: "Search documents" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Search symptoms" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Search procedures" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Search notes" })).toBeInTheDocument();

  expect(screen.getAllByRole("button", { name: "Search" })).toHaveLength(4);
  expect(screen.getAllByRole("button", { name: "Clear" })).toHaveLength(4);
  expect(screen.getAllByRole("textbox", { name: "Keyword" })).toHaveLength(4);
});

// Its own budget: this test passes in well under a second alone, but went past
// Vitest's 5 s default under full-suite load on a slow CI runner.
test("SearchPage lets one section search independently", async () => {
  const fetchMock = vi.fn((url) => {
    if (url === "/api/search/documents?sort=relevance&limit=25") {
      return jsonResponse({
        results: [
          {
            id: 11,
            title: "Throttle body reference",
            originalFilename: "throttle-body.pdf",
            system: "Engine",
            documentType: "Reference",
            source: "Manual",
            pageCount: 2,
            extractionStatus: "completed",
            isFavorite: false,
            snippet: "Throttle body cleaning and airflow checks.",
            snippetField: "Extracted text",
          },
        ],
        total: 1,
        filters: {
          systems: ["Engine"],
          documentTypes: ["Reference"],
        },
      });
    }

    if (url === "/api/search/symptoms?sort=newest") {
      return jsonResponse({
        results: [
          {
            id: 21,
            title: "Idle flare on cold start",
            system: "Engine",
            status: "monitoring",
            confidence: "medium",
            linkedDocumentCount: 1,
            snippet: "RPM jumps for a few seconds.",
            snippetField: "Description",
          },
        ],
        total: 1,
        filters: {
          systems: ["Engine"],
          statuses: ["monitoring"],
        },
      });
    }

    if (url === "/api/search/symptoms?q=idle&sort=newest") {
      return jsonResponse({
        results: [
          {
            id: 21,
            title: "Idle flare on cold start",
            system: "Engine",
            status: "monitoring",
            confidence: "medium",
            linkedDocumentCount: 1,
            snippet: "RPM jumps for a few seconds.",
            snippetField: "Description",
          },
        ],
        total: 1,
        filters: {
          systems: ["Engine"],
          statuses: ["monitoring"],
        },
      });
    }

    if (url === "/api/search/procedures?sort=newest") {
      return jsonResponse({
        results: [],
        total: 0,
        filters: {
          systems: ["Engine"],
          difficulties: ["beginner"],
        },
      });
    }

    if (url === "/api/search/notes?sort=newest") {
      return jsonResponse({
        results: [
          {
            id: 31,
            title: "Cold-start idle note",
            noteType: "observation",
            relatedEntityType: "symptom",
            relatedEntityId: 21,
            linkedTitle: "Idle flare on cold start",
            snippet: "Idle settles after throttle body cleaning.",
            snippetField: "Content",
          },
        ],
        total: 1,
        filters: {
          noteTypes: ["observation"],
          relatedEntityTypes: ["symptom"],
        },
      });
    }

    if (url === "/api/attachments/all") {
      return jsonResponse({ attachments: [], total: 0 });
    }

    throw new Error(`Unexpected fetch call: ${url}`);
  });

  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const symptomsSection = (await screen.findByRole("heading", { name: "Search symptoms" })).closest(
    "section"
  );
  expect(symptomsSection).not.toBeNull();

  fireEvent.change(within(symptomsSection).getByRole("textbox", { name: "Keyword" }), {
    target: { value: "idle" },
  });
  fireEvent.click(within(symptomsSection).getByRole("button", { name: "Search" }));

  await waitFor(() => {
    expect(fetchMock).toHaveBeenCalledWith("/api/search/symptoms?q=idle&sort=newest");
  });

  expect(
    within(symptomsSection).getByRole("link", { name: "Open symptom Idle flare on cold start" })
  ).toHaveAttribute("href", "/symptoms?symptomId=21#symptom-library");

  const notesSection = screen.getByRole("heading", { name: "Search notes" }).closest("section");
  expect(notesSection).not.toBeNull();
  expect(
    within(notesSection).getByRole("link", { name: "Open note Cold-start idle note" })
  ).toHaveAttribute("href", "/notes?noteId=31#note-library");

  expect(screen.getByText("Throttle body reference")).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledWith("/api/search/documents?sort=relevance&limit=25");
  expect(fetchMock).toHaveBeenCalledWith("/api/search/procedures?sort=newest");
  expect(fetchMock).toHaveBeenCalledWith("/api/search/notes?sort=newest");
}, 15000);

// ---- Evidence source navigation -------------------------------------------
//
// The Ask UI tells the owner to check retrieved passages themselves. These
// tests hold it to that: every source card that names an available document
// must offer a real way to open it, and a source that cannot be opened must say
// so instead of rendering a link that goes nowhere.

async function askAndGetSection(askPayload, question = "What is the oil drain plug torque?") {
  const baseSearchFetchMock = createEmptySearchFetchMock();
  const fetchMock = vi.fn((url, options) =>
    url === "/api/ask" ? jsonResponse(askPayload) : baseSearchFetchMock(url, options)
  );

  vi.stubGlobal("fetch", fetchMock);

  render(
    <MemoryRouter initialEntries={["/search"]}>
      <SearchPage />
    </MemoryRouter>
  );

  const askSection = (
    await screen.findByRole("heading", { name: "Ask a question" })
  ).closest("section");

  fireEvent.change(within(askSection).getByRole("textbox", { name: "Question" }), {
    target: { value: question },
  });
  fireEvent.click(within(askSection).getByRole("button", { name: "Ask question" }));

  return askSection;
}

const notFoundContextPayload = (passage) => ({
  question: "What is the oil drain plug torque?",
  status: "not_found",
  answer: "The uploaded documents do not contain enough information to answer that.",
  citations: [],
  retrievedContext: [passage],
});

test("a retrieved-context passage offers an open action and keeps its unused-context wording", async () => {
  const snippet = "Water pump bolt torque table row from the engine manual.";
  const askSection = await askAndGetSection(
    notFoundContextPayload({
      documentId: 12,
      documentTitle: "Engine Mechanical Torque Specifications",
      originalFilename: "engine-torque.pdf",
      pageNumber: 72,
      chunkIndex: 4,
      snippet,
      documentAvailable: true,
    })
  );

  expect(await within(askSection).findByText(snippet)).toBeInTheDocument();

  // The distinction between "used to answer" and "merely retrieved" survives.
  expect(
    within(askSection).getByRole("heading", {
      name: "Retrieved context (may include passages the answer did not use)",
    })
  ).toBeInTheDocument();
  expect(
    within(askSection).getByText(/They were not used to answer it, so check/)
  ).toBeInTheDocument();
  expect(within(askSection).queryByText("Sources")).not.toBeInTheDocument();

  // ...and "check them yourself" is now something the owner can actually do.
  const openLink = within(askSection).getByRole("link", {
    name: "Open Engine Mechanical Torque Specifications at page 72 (PDF opens in a new tab)",
  });
  expect(openLink).toHaveAttribute("href", "/api/documents/12/file#page=72");
  expect(openLink).toHaveAttribute("target", "_blank");
});

test("a source whose document is unavailable explains itself instead of linking", async () => {
  const snippet = "Torque the drain plug to 37 Nm.";
  const askSection = await askAndGetSection(
    notFoundContextPayload({
      documentId: 12,
      documentTitle: "Deleted Manual",
      originalFilename: "deleted.pdf",
      pageNumber: 3,
      chunkIndex: 0,
      snippet,
      documentAvailable: false,
    })
  );

  expect(await within(askSection).findByText(snippet)).toBeInTheDocument();
  expect(
    within(askSection).getByText(
      /Source unavailable — the PDF for this document is not in your workspace/
    )
  ).toBeInTheDocument();
  expect(within(askSection).queryByRole("link", { name: /^Open Deleted Manual/ })).toBeNull();
});

test("a source action prefers the real document title over a chunk-shaped filename", async () => {
  const snippet = "Oil filter cap torque is 25 Nm.";
  const askSection = await askAndGetSection(
    notFoundContextPayload({
      documentId: 9,
      documentTitle: "Lubrication System",
      // Bulk-split manuals arrive with names like this; the title must win.
      originalFilename: "chunk_001.pdf",
      pageNumber: 72,
      chunkIndex: 1,
      snippet,
    })
  );

  expect(await within(askSection).findByText(snippet)).toBeInTheDocument();
  expect(within(askSection).getByText("Lubrication System, page 72")).toBeInTheDocument();
  expect(within(askSection).queryByText(/chunk_001/)).toBeNull();
  expect(
    within(askSection).getByRole("link", {
      name: "Open Lubrication System at page 72 (PDF opens in a new tab)",
    })
  ).toBeInTheDocument();
});

test("two passages from the same document and page each open that page", async () => {
  const askSection = await askAndGetSection({
    question: "What is the oil drain plug torque?",
    status: "not_found",
    answer: "The uploaded documents do not contain enough information to answer that.",
    citations: [],
    retrievedContext: [
      {
        documentId: 4,
        documentTitle: "Oil Manual",
        originalFilename: "oil.pdf",
        pageNumber: 2,
        chunkIndex: 0,
        snippet: "First passage about the drain plug.",
      },
      {
        documentId: 4,
        documentTitle: "Oil Manual",
        originalFilename: "oil.pdf",
        pageNumber: 2,
        chunkIndex: 1,
        snippet: "Second passage about the drain plug gasket.",
      },
    ],
  });

  expect(
    await within(askSection).findByText("First passage about the drain plug.")
  ).toBeInTheDocument();

  const links = within(askSection).getAllByRole("link", {
    name: "Open Oil Manual at page 2 (PDF opens in a new tab)",
  });
  expect(links).toHaveLength(2);
  links.forEach((link) => {
    expect(link).toHaveAttribute("href", "/api/documents/4/file#page=2");
  });
});

test("a title with quotes and slashes cannot corrupt the source link", async () => {
  const snippet = "Brake caliper bolt torque.";
  const askSection = await askAndGetSection(
    notFoundContextPayload({
      documentId: 8,
      documentTitle: 'Brakes "front/rear" #2 & <notes>',
      originalFilename: "brakes.pdf",
      pageNumber: 11,
      chunkIndex: 0,
      snippet,
    })
  );

  expect(await within(askSection).findByText(snippet)).toBeInTheDocument();

  const openLink = within(askSection).getByRole("link", {
    name: 'Open Brakes "front/rear" #2 & <notes> at page 11 (PDF opens in a new tab)',
  });
  expect(openLink).toHaveAttribute("href", "/api/documents/8/file#page=11");
});

test("an unverified legacy answer still gets openable context without looking document-backed", async () => {
  const snippet = "The oil drain plug torque is 27 ft-lb.";
  const askSection = await askAndGetSection({
    question: "What is the oil filter cap torque?",
    // Old shape: "answered" prose plus every retrieved passage as a citation.
    status: "answered",
    answer: "The oil filter cap torque is 27 ft-lb.",
    citations: [
      {
        documentId: 7,
        documentTitle: "Oil Manual",
        originalFilename: "oil.pdf",
        pageNumber: 1,
        chunkIndex: 0,
        snippet,
        documentAvailable: true,
      },
    ],
  });

  expect(
    await within(askSection).findByText("Unverified AI answer — not document-backed")
  ).toBeInTheDocument();
  expect(within(askSection).queryByText("From your documents")).not.toBeInTheDocument();
  expect(within(askSection).queryByText("Sources")).not.toBeInTheDocument();

  // The downgraded passage is openable, but only as retrieved context.
  expect(
    within(askSection).getByRole("heading", {
      name: "Retrieved context (may include passages the answer did not use)",
    })
  ).toBeInTheDocument();
  expect(
    within(askSection).getByRole("link", {
      name: "Open Oil Manual at page 1 (PDF opens in a new tab)",
    })
  ).toHaveAttribute("href", "/api/documents/7/file#page=1");
});

// ---- The manual's printed figure beside a claim (owner decision D1) --------
//
// Synthetic one-line quotes only; none of this is text from a real manual.

const hubNutQuote = "Hub nut torque 103 N*m (1,050 kgf*cm, 76 ft.*lbf)";

const printedFiguresPayload = (claims) => ({
  question: "What is the hub nut torque?",
  status: "answered",
  answer: "",
  citations: [
    {
      documentId: 7,
      documentTitle: "Axle Manual",
      originalFilename: "axle.pdf",
      pageNumber: 3,
      chunkIndex: 0,
      snippet: hubNutQuote,
      documentAvailable: true,
    },
  ],
  evidence: {
    documentSupported: claims.map((overrides) => ({
      evidenceQuote: hubNutQuote,
      documentId: 7,
      documentTitle: "Axle Manual",
      pageNumber: 3,
      chunkIndex: 0,
      ...overrides,
    })),
    generalGuidance: [],
    gaps: [],
  },
});

async function claimItem(askSection, claim) {
  return (await within(askSection).findByText(claim)).closest("li");
}

test("a verified claim shows the figure the manual prints beside it", async () => {
  const askSection = await askAndGetSection(
    printedFiguresPayload([
      { claim: "Tighten the hub nut to 76 ft-lbs.", printedFigures: ["76 ft.*lbf"] },
      {
        claim: "The hub nut torque is 103 N·m (1050 kgf-cm).",
        printedFigures: ["103 N*m", "1,050 kgf*cm"],
      },
    ]),
    "What is the hub nut torque?"
  );

  const single = await claimItem(askSection, "Tighten the hub nut to 76 ft-lbs.");
  expect(within(single).getByText("Manual prints:")).toBeInTheDocument();
  expect(within(single).getByText("76 ft.*lbf")).toBeInTheDocument();

  // A thousands separator is the manual's own, so figures are not comma-joined.
  const pair = await claimItem(askSection, "The hub nut torque is 103 N·m (1050 kgf-cm).");
  expect(within(pair).getByText("103 N*m")).toBeInTheDocument();
  expect(within(pair).getByText("1,050 kgf*cm")).toBeInTheDocument();
  expect(within(pair).getByText("Manual prints:").closest("p")).toHaveTextContent(
    "Manual prints: 103 N*m; 1,050 kgf*cm"
  );
});

test("a claim with no printed figure, or none that is in its quote, shows no figure line", async () => {
  const askSection = await askAndGetSection(
    printedFiguresPayload([
      { claim: "Replace the hub nut with a new one.", printedFigures: [] },
      { claim: "The hub nut must not be reused." },
      // A figure the shown quote does not contain would be a figure from nowhere.
      { claim: "Tighten the hub nut to 99 ft-lbs.", printedFigures: ["99 ft.*lbf"] },
      { claim: "Torque the hub nut to 103 N*m.", printedFigures: "103 N*m" },
      { claim: "Hub nut torque is 76 ft-lbf.", printedFigures: ["76 ft.*lbf", 76] },
    ]),
    "What is the hub nut torque?"
  );

  for (const claim of [
    "Replace the hub nut with a new one.",
    "The hub nut must not be reused.",
    "Tighten the hub nut to 99 ft-lbs.",
    "Torque the hub nut to 103 N*m.",
    "Hub nut torque is 76 ft-lbf.",
  ]) {
    const item = await claimItem(askSection, claim);

    // The claim itself still renders; only the figure line is withheld.
    expect(item, claim).not.toBeNull();
    expect(within(item).queryByText("Manual prints:"), claim).not.toBeInTheDocument();
  }
});

// ---- Which engine the cited text gives a claim for (N5, PR #210 review 5) ----
//
// The server reports, per accepted claim, whether the cited text names the
// owner's engine for it. A claim whose source names no engine is still shown --
// most of the library names none -- but with its own line saying so, beside
// the claim, rather than only the general note above the list. Synthetic text.

const ENGINE_LINE = /^Engine:/;

function engineLine(item) {
  return within(item).getByText(ENGINE_LINE);
}

test("each verified claim says which engine its cited text gives it for", async () => {
  const askSection = await askAndGetSection(
    printedFiguresPayload([
      {
        claim: "The hub nut torque is 103 N*m.",
        applicability: { verdict: "applies", engine: "2ZR-FE", excludedEngine: null },
      },
      {
        claim: "Tighten the hub nut to 76 ft-lbs.",
        applicability: { verdict: "not_stated", engine: null, excludedEngine: "2AZ-FE" },
      },
      {
        claim: "Use a new hub nut.",
        applicability: { verdict: "not_stated", engine: null, excludedEngine: null },
      },
      {
        claim: "Stake the hub nut.",
        applicability: { verdict: "unresolved", engine: null, excludedEngine: null },
      },
    ]),
    "What is the hub nut torque?"
  );

  expect(engineLine(await claimItem(askSection, "The hub nut torque is 103 N*m."))).toHaveTextContent(
    "Engine: the cited text gives this for the 2ZR-FE."
  );
  expect(engineLine(await claimItem(askSection, "Tighten the hub nut to 76 ft-lbs."))).toHaveTextContent(
    "Engine: the cited text rules out the 2AZ-FE but does not name yours. Check that the page covers your engine."
  );
  expect(engineLine(await claimItem(askSection, "Use a new hub nut."))).toHaveTextContent(
    "Engine: the cited text does not say which engine this is for. Check that the page covers your engine."
  );
  expect(engineLine(await claimItem(askSection, "Stake the hub nut."))).toHaveTextContent(
    "Engine: the cited text does not make clear which engine this is for. Check that the page covers your engine."
  );
});

test("a missing or inconsistent engine field never reads as a match", async () => {
  const askSection = await askAndGetSection(
    printedFiguresPayload([
      { claim: "The hub nut torque is 103 N*m." },
      // The reviewer's case: the engine the source excludes, named as the match.
      {
        claim: "Tighten the hub nut to 76 ft-lbs.",
        applicability: { verdict: "applies", engine: "2AZ-FE", excludedEngine: "2AZ-FE" },
      },
      { claim: "Use a new hub nut.", applicability: { verdict: "applies", engine: null, excludedEngine: null } },
      { claim: "Stake the hub nut.", applicability: { verdict: "confirmed", engine: "2ZR-FE", excludedEngine: null } },
      { claim: "Clean the hub.", applicability: "applies" },
      // An exclusion is never a confirmation.
      { claim: "Seat the hub nut.", applicability: { verdict: "applies", engine: "2ZR-FE", excludedEngine: "2AZ-FE" } },
    ]),
    "What is the hub nut torque?"
  );

  for (const claim of [
    "The hub nut torque is 103 N*m.",
    "Tighten the hub nut to 76 ft-lbs.",
    "Use a new hub nut.",
    "Stake the hub nut.",
    "Clean the hub.",
    "Seat the hub nut.",
  ]) {
    const line = engineLine(await claimItem(askSection, claim));
    expect(line, claim).toHaveTextContent("Engine: not checked for this claim. Check that the page covers your engine.");
    expect(line.textContent, claim).not.toMatch(/gives this for/);
  }
});
