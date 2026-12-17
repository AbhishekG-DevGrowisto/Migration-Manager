import type { RequestHandler } from "express";
import multer from "multer";
import path from "node:path";
import { originalDir } from "../config/paths.js";
import { MAX_UPLOAD_BYTES } from "../schemas/file.schema.js";
import { projectIdParams } from "../schemas/project.schema.js";
import { HttpError } from "./errorHandler.js";
import { detectKind, SUPPORTED_EXTENSIONS } from "../parsers/index.js";
import { assertUploadable, newFileId } from "../services/file.service.js";

/** Runs before multer: validates the project and reserves the id the file is stored under. */
export const prepareUpload: RequestHandler = async (req, res, next) => {
  try {
    const { id } = projectIdParams.parse(req.params);
    await assertUploadable(id);
    res.locals.fileId = newFileId();
    next();
  } catch (err) {
    next(err);
  }
};

const storage = multer.diskStorage({
  destination: (req, _file, cb) => cb(null, originalDir(projectIdParams.parse(req.params).id)),
  filename: (req, file, cb) => {
    // Stored under a generated name: the user-supplied name never touches the filesystem path.
    const fileId = req.res?.locals.fileId as string;
    cb(null, `${fileId}${path.extname(file.originalname).toLowerCase()}`);
  },
});

export const uploadSingle = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!detectKind(file.originalname)) {
      const legacy = path.extname(file.originalname).toLowerCase() === ".xls";
      cb(
        new HttpError(
          415,
          legacy
            ? "Legacy .xls files are not supported. Re-save the workbook as .xlsx or CSV."
            : `Unsupported file type. Supported: ${SUPPORTED_EXTENSIONS.join(", ")}`,
        ),
      );
      return;
    }
    cb(null, true);
  },
}).single("file");
