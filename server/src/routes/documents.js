import fs from "node:fs/promises";
import path from "node:path";
import multer from "multer";
import { Router } from "express";
import { config } from "../config.js";
import {
  changeDocumentArchiveState,
  countDocuments,
  createDocument,
  deleteDocument,
  DOCUMENT_LIST_SORT_KEYS,
  DuplicateDocumentError,
  getDocument,
  getDocumentFilterOptions,
  getDocumentFileLocation,
  getDocumentFileRecord,
  getDocumentMetadataRecord,
  listDocuments,
  reextractDocument,
  resolveStoredFilePath,
  updateDocumentMetadata,
} from "../services/documentService.js";
import { setDocumentTags } from "../services/documentTagService.js";
import { hasOwnField, normalizeText } from "../utils/text.js";
import { parsePageLimit, parsePageOffset, parsePositiveInt } from "../utils/http.js";
import { hasPdfSignature } from "../utils/pdfSignature.js";
import { formatContentDisposition } from "../utils/contentDisposition.js";

export const documentsRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.maxUploadSizeMb * 1024 * 1024,
    // fileSize alone does not bound field/part counts, so cap them too: this
    // route only needs one file plus a handful of metadata text fields.
    files: 1,
    fields: 20,
    parts: 25,
    // No field here is array-indexed, and multer leaves this guard off by
    // default: an index near 2^32 pins the CPU (GHSA-535w-7cp7-47q4).
    fieldArrayIndexLimit: 0,
  },
  // Browsers send a file's name as UTF-8; without this, busboy reads it as
  // Latin-1 and "❗️TSB.pdf" is saved as "â\x9D\x97ï¸\x8FTSB.pdf".
  defParamCharset: "utf8",
  fileFilter: (_request, file, callback) => {
    const isPdf =
      file.mimetype === "application/pdf" ||
      path.extname(file.originalname || "").toLowerCase() === ".pdf";

    if (!isPdf) {
      callback(new Error("Only PDF files are allowed right now."));
      return;
    }

    callback(null, true);
  },
});

function runUploadMiddleware(request, response) {
  return new Promise((resolve, reject) => {
    upload.single("pdfFile")(request, response, (error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}

function getQueryString(request, name) {
  return typeof request.query[name] === "string" ? request.query[name] : "";
}

// Filters and ordering for the list. Only plain strings count: Express parses
// `?system=a&system=b` into an array, which would otherwise reach SQL binding.
function readDocumentListOptions(request) {
  const sort = getQueryString(request, "sort");

  return {
    system: getQueryString(request, "system"),
    documentType: getQueryString(request, "documentType"),
    favorite: getQueryString(request, "favorite"),
    bookmarked: getQueryString(request, "bookmarked"),
    tag: getQueryString(request, "tag"),
    archived: getQueryString(request, "archived"),
    sort: DOCUMENT_LIST_SORT_KEYS.includes(sort) ? sort : "",
  };
}

documentsRouter.get("/", (request, response) => {
  // `total` is the whole library in the chosen archive view (the active
  // library by default; `?archived=only` or `all` otherwise); `matched` is how
  // many documents the other filters leave. They are equal when no other filter
  // is applied.
  const options = readDocumentListOptions(request);
  const total = countDocuments({ archived: options.archived });

  // Backward compatible: with no `limit` query, return every document. No page
  // asks for that any more -- since N7 every link picker searches
  // `/api/search/documents` a page at a time -- but API clients and the smoke
  // test still may. When `limit` is supplied, page through with a sane cap so a
  // huge library cannot be pulled at once.
  if (request.query.limit === undefined) {
    const documents = listDocuments(options);
    response.json({ documents, total, matched: documents.length });
    return;
  }

  const limit = parsePageLimit(request.query.limit, { defaultLimit: 50, maxLimit: 200 });
  const offset = parsePageOffset(request.query.offset);
  const documents = listDocuments({ ...options, limit, offset });
  const matched = countDocuments(options);

  response.json({ documents, total, matched, limit, offset });
});

// The values the Documents page's filter dropdowns offer, built from the whole
// library so a filtered or paged view never shrinks its own choices. Declared
// before `/:id` so "filter-options" is never read as a document id.
documentsRouter.get("/filter-options", (_request, response) => {
  response.json(getDocumentFilterOptions());
});

documentsRouter.get("/:id", (request, response) => {
  const documentId = parsePositiveInt(request.params.id);

  if (documentId === null) {
    response.status(400).json({
      error: "Document ID must be a positive number.",
    });
    return;
  }

  const document = getDocument(documentId);

  if (!document) {
    response.status(404).json({
      error: "Document not found.",
    });
    return;
  }

  response.json({ document });
});

documentsRouter.get("/:id/file", async (request, response) => {
  const documentId = parsePositiveInt(request.params.id);

  if (documentId === null) {
    response.status(400).json({
      error: "Document ID must be a positive number.",
    });
    return;
  }

  const document = getDocumentFileRecord(documentId);

  if (!document) {
    response.status(404).json({
      error: "Document not found.",
    });
    return;
  }

  const resolvedFile = resolveStoredFilePath(document);

  if (!resolvedFile) {
    response.status(404).json({
      error: "Uploaded file reference is missing for this document.",
    });
    return;
  }

  const { safeFileName, absoluteFilePath } = resolvedFile;

  try {
    await fs.access(absoluteFilePath);
  } catch {
    response.status(404).json({
      error: "Uploaded file was not found on disk.",
    });
    return;
  }

  // Every document is a PDF (uploads and imports check the bytes). A few early
  // uploads saved file_type as application/octet-stream, which made the
  // browser download them instead of opening them.
  response.setHeader("Content-Type", "application/pdf");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader(
    "Content-Disposition",
    formatContentDisposition({
      type: "inline",
      fallbackName: safeFileName,
      fileName: String(document.original_filename || safeFileName),
    })
  );

  response.sendFile(absoluteFilePath);
});

documentsRouter.post("/upload", async (request, response) => {
  const totalBeforeUpload = countDocuments();

  try {
    await runUploadMiddleware(request, response);
  } catch (error) {
    if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
      response.status(400).json({
        error: `PDF is too large. The limit is ${config.maxUploadSizeMb} MB.`,
      });
      return;
    }

    response.status(400).json({
      error: error.message || "Could not upload the PDF.",
    });
    return;
  }

  if (!request.file) {
    response.status(400).json({
      error: "Please choose a PDF file to upload.",
    });
    return;
  }

  // The filter above trusts the name and the MIME type; this reads the bytes,
  // before anything is written to disk or the database (audit 2A-09).
  if (!hasPdfSignature(request.file.buffer)) {
    response.status(400).json({
      error:
        "This file is not a PDF, even though its name ends in .pdf. A web page saved from a browser often looks like this. Download the PDF itself and upload that.",
    });
    return;
  }

  const system = normalizeText(request.body.system);
  const documentType = normalizeText(request.body.documentType);

  if (!system || !documentType) {
    response.status(400).json({
      error: "System and document type are required.",
    });
    return;
  }

  const originalFilename = request.file.originalname;
  const titleInput = normalizeText(request.body.title);
  const subsystem = normalizeText(request.body.subsystem);
  const source = normalizeText(request.body.source);
  const notes = normalizeText(request.body.notes);
  // Multipart form fields arrive as strings, so accept "true" (or a real boolean).
  const isBookmarked =
    request.body.isBookmarked === "true" || request.body.isBookmarked === true;

  try {
    const newDocument = await createDocument({
      fileBuffer: request.file.buffer,
      originalFilename,
      mimetype: request.file.mimetype,
      titleInput,
      system,
      subsystem,
      documentType,
      source,
      notes,
      isBookmarked,
      tags: request.body.tags,
      hasTags: hasOwnField(request.body, "tags"),
    });

    response.status(201).json({
      message: `Uploaded ${originalFilename} successfully.`,
      document: newDocument,
      totalDocuments: totalBeforeUpload + 1,
    });
  } catch (error) {
    if (error instanceof DuplicateDocumentError) {
      response.status(409).json({
        error: error.message,
        existingDocument: error.existingDocument,
      });
      return;
    }

    response.status(500).json({
      error: error.message || "Could not save the uploaded document.",
    });
  }
});

documentsRouter.post("/:id/extract", async (request, response) => {
  const documentId = parsePositiveInt(request.params.id);

  if (documentId === null) {
    response.status(400).json({
      error: "Document ID must be a positive number.",
    });
    return;
  }

  const existingDocument = getDocumentFileLocation(documentId);

  if (!existingDocument) {
    response.status(404).json({
      error: "Document not found.",
    });
    return;
  }

  const resolvedFile = resolveStoredFilePath(existingDocument);

  if (!resolvedFile) {
    response.status(404).json({
      error: "Uploaded file reference is missing for this document.",
    });
    return;
  }

  const { absoluteFilePath } = resolvedFile;

  let fileBuffer;

  try {
    fileBuffer = await fs.readFile(absoluteFilePath);
  } catch {
    response.status(404).json({
      error: "Uploaded file was not found on disk.",
    });
    return;
  }

  const updatedDocument = await reextractDocument(documentId, fileBuffer);

  response.json({
    message: "Extraction re-run complete.",
    document: updatedDocument,
  });
});

// Soft archive and restore (library cleanup). Both keep the row, chunks,
// embeddings, links, and PDF untouched; only the archive columns change and
// the change is journalled. A repeated call is a no-op that reports
// `already_archived` / `not_archived`. Writes, so the request guard's
// same-origin rule applies as it does to every /api write.
function handleArchiveChange(action) {
  return (request, response) => {
    const documentId = parsePositiveInt(request.params.id);

    if (documentId === null) {
      response.status(400).json({ error: "Document ID must be a positive number." });
      return;
    }

    if (!getDocumentFileLocation(documentId)) {
      response.status(404).json({ error: "Document not found." });
      return;
    }

    const reason = typeof request.body?.reason === "string" ? request.body.reason : "";

    if (action === "archive" && !reason.trim()) {
      response.status(400).json({ error: "Give a reason for archiving; it is kept in the audit log." });
      return;
    }

    try {
      const change = changeDocumentArchiveState(documentId, action, reason);
      response.json({ change, document: getDocument(documentId) });
    } catch (error) {
      response.status(400).json({ error: error.message || `Could not ${action} the document.` });
    }
  };
}

documentsRouter.post("/:id/archive", handleArchiveChange("archive"));
documentsRouter.post("/:id/restore", handleArchiveChange("restore"));

documentsRouter.delete("/:id", async (request, response) => {
  const documentId = parsePositiveInt(request.params.id);

  if (documentId === null) {
    response.status(400).json({
      error: "Document ID must be a positive number.",
    });
    return;
  }

  const existingDocument = getDocumentFileLocation(documentId);

  if (!existingDocument) {
    response.status(404).json({
      error: "Document not found.",
    });
    return;
  }

  try {
    const cleanup = await deleteDocument(existingDocument);

    response.json({
      message: "Document deleted.",
      cleanup,
    });
  } catch (error) {
    response.status(500).json({
      error: error.message || "Could not delete document.",
    });
  }
});

documentsRouter.put("/:id", (request, response) => {
  const documentId = parsePositiveInt(request.params.id);

  if (documentId === null) {
    response.status(400).json({
      error: "Document ID must be a positive number.",
    });
    return;
  }

  const existingDocument = getDocumentMetadataRecord(documentId);

  if (!existingDocument) {
    response.status(404).json({
      error: "Document not found.",
    });
    return;
  }

  const title = hasOwnField(request.body, "title")
    ? normalizeText(request.body.title)
    : existingDocument.title;
  const system = hasOwnField(request.body, "system")
    ? normalizeText(request.body.system)
    : existingDocument.system;
  const subsystem = hasOwnField(request.body, "subsystem")
    ? normalizeText(request.body.subsystem)
    : existingDocument.subsystem || "";
  const documentType = hasOwnField(request.body, "documentType")
    ? normalizeText(request.body.documentType)
    : existingDocument.document_type;
  const source = hasOwnField(request.body, "source")
    ? normalizeText(request.body.source)
    : existingDocument.source || "";
  const notes = hasOwnField(request.body, "notes")
    ? normalizeText(request.body.notes)
    : existingDocument.notes || "";
  const isFavorite =
    typeof request.body.isFavorite === "boolean"
      ? request.body.isFavorite
      : Boolean(existingDocument.is_favorite);
  const isBookmarked =
    typeof request.body.isBookmarked === "boolean"
      ? request.body.isBookmarked
      : Boolean(existingDocument.is_bookmarked);

  if (!title || !system || !documentType) {
    response.status(400).json({
      error: "Title, system, and document type are required.",
    });
    return;
  }

  updateDocumentMetadata(documentId, {
    title,
    system,
    subsystem,
    documentType,
    source,
    notes,
    isFavorite,
    isBookmarked,
  });

  if (hasOwnField(request.body, "tags")) {
    setDocumentTags(documentId, request.body.tags);
  }

  const updatedDocument = getDocument(documentId);

  response.json({
    message: "Document metadata updated.",
    document: updatedDocument,
  });
});
