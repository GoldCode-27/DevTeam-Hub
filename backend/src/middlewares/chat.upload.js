import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

/**
 * Chat attachment upload (Developer 7)
 *
 * Same rules as Dev 4's uploadResourceFile (10 MB, one file, any type, random
 * file name) but files go to uploads/chat/YYYY/MM instead of uploads/resources.
 * Stored paths are signed and served by utils/storage.js (Dev 4), and upload
 * errors are translated by handleUploadError from uploadMiddleware.js (Dev 4).
 */
const UPLOAD_ROOT = path.resolve(process.env.UPLOAD_DIR ?? 'uploads');
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const now = new Date();
    const year = String(now.getFullYear());
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const targetFolder = path.join(UPLOAD_ROOT, 'chat', year, month);

    try {
      fs.mkdirSync(targetFolder, { recursive: true });
      cb(null, targetFolder);
    } catch (error) {
      cb(error, null);
    }
  },
  filename: (req, file, cb) => {
    // Keep only a safe extension; the real name is a random UUID.
    const rawExtension = path.extname(file.originalname ?? '').toLowerCase();
    const cleanExtension = rawExtension.replace(/[^a-z0-9.]/g, '').slice(0, 10);
    cb(null, `${crypto.randomUUID()}${cleanExtension}`);
  },
});

export const chatUpload = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 1, // one attachment per message
    fields: 5, // content only; extra text fields are not needed
  },
});