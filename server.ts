import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import express from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { type DecodedIdToken, getAuth } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';
import heicConvert from 'heic-convert';
import sharp from 'sharp';
import { createServer as createViteServer } from 'vite';

const execFileAsync = promisify(execFile);

const firebaseConfigPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8')) as {
  projectId: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
};

const configuredBucketName = process.env.GCS_BUCKET?.trim() || '';
const adminApp = getApps().length
  ? getApp()
  : initializeApp({
      projectId: firebaseConfig.projectId,
      ...(configuredBucketName ? { storageBucket: configuredBucketName } : {}),
    });
const adminAuth = getAuth(adminApp);
const firestoreDatabaseId = firebaseConfig.firestoreDatabaseId || '(default)';

const UPLOADS_DIR = process.env.UPLOADS_DIR?.trim()
  ? path.resolve(process.env.UPLOADS_DIR.trim())
  : path.resolve(process.cwd(), 'uploads');
const ASSETS_IMAGES_DIR = path.resolve(process.cwd(), 'src', 'assets', 'images');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

let gcsBucketReady: boolean | null = null;
async function getOptionalStorageBucket() {
  if (!configuredBucketName) return null;
  const bucket = getStorage(adminApp).bucket(configuredBucketName);
  if (gcsBucketReady === null) {
    try {
      const [exists] = await bucket.exists();
      gcsBucketReady = Boolean(exists);
    } catch {
      gcsBucketReady = false;
    }
  }
  return gcsBucketReady ? bucket : null;
}

async function mirrorFileToCloudStorage(filename: string, localPath: string): Promise<void> {
  const bucket = await getOptionalStorageBucket();
  if (!bucket) return;
  try {
    await bucket.upload(localPath, {
      destination: `uploads/${filename}`,
      resumable: false,
      metadata: {
        cacheControl: 'public, max-age=31536000, immutable',
      },
    });
  } catch {
    // Non-fatal fallback to local UPLOADS_DIR
  }
}

async function restoreFileFromCloudStorage(filename: string, localPath: string): Promise<boolean> {
  const bucket = await getOptionalStorageBucket();
  if (!bucket) return false;
  try {
    const file = bucket.file(`uploads/${filename}`);
    const [exists] = await file.exists();
    if (!exists) return false;
    await file.download({ destination: localPath });
    return fs.existsSync(localPath);
  } catch {
    return false;
  }
}

async function removeFileFromCloudStorage(filename: string): Promise<void> {
  const bucket = await getOptionalStorageBucket();
  if (!bucket) return;
  try {
    await bucket.file(`uploads/${filename}`).delete({ ignoreNotFound: true });
  } catch {
    // Non-fatal
  }
}

const SAFE_FILENAME_RE = /^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp|mp4|webm|mov|mp3|m4a|wav|ogg|aac)$/;
const SAFE_ASSET_RE = /^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/;
const DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_AUDIO_BYTES = 40 * 1024 * 1024;
const MAX_CAPTION_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB safety ceiling
const MAX_VIDEO_CHUNK_BYTES = 8 * 1024 * 1024;
const VIDEO_CONTENT_TYPE_MAP: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};
const AUDIO_CONTENT_TYPE_MAP: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/x-mpeg': 'mp3',
  'audio/x-mpeg-3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
};

interface ChunkUploadSession {
  uploadId: string;
  uid: string;
  ext: string;
  tempPath: string;
  metaPath: string;
  finalFilename: string;
  totalBytes: number;
  receivedChunks: Record<string, number>;
  createdAt: number;
}

const chunkUploadSessions = new Map<string, ChunkUploadSession>();

function computeSessionReceivedBytes(session: ChunkUploadSession): number {
  return Object.values(session.receivedChunks).reduce((sum, n) => sum + n, 0);
}

async function persistSessionMeta(session: ChunkUploadSession): Promise<void> {
  try {
    await fs.promises.writeFile(session.metaPath, JSON.stringify(session), 'utf8');
  } catch {
    // Non-fatal metadata mirror
  }
}

async function loadChunkSession(uploadId: string): Promise<ChunkUploadSession | null> {
  const existing = chunkUploadSessions.get(uploadId);
  if (existing) return existing;
  if (!/^[a-zA-Z0-9_-]+$/.test(uploadId)) return null;
  const metaPath = path.join(UPLOADS_DIR, `.part_${uploadId}.meta.json`);
  try {
    const raw = await fs.promises.readFile(metaPath, 'utf8');
    const parsed = JSON.parse(raw) as ChunkUploadSession;
    if (
      parsed &&
      parsed.uploadId === uploadId &&
      typeof parsed.tempPath === 'string' &&
      fs.existsSync(parsed.tempPath)
    ) {
      chunkUploadSessions.set(uploadId, parsed);
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

interface UpscaleJob {
  id: string;
  uid: string;
  mediaType: 'photo' | 'video';
  status: 'processing' | 'done' | 'error';
  progress: number;
  url?: string;
  width?: number;
  height?: number;
  originalWidth?: number;
  originalHeight?: number;
  qualityTier?: 'hd_upscaled' | 'uhd_4k';
  error?: string;
  createdAt: number;
}

const upscaleJobs = new Map<string, UpscaleJob>();

// Bound concurrent heavy CPU image/video processing to prevent OOM on large batches
let activeUpscaleWorkers = 0;
const upscaleWaitQueue: Array<() => void> = [];
const MAX_CONCURRENT_UPSCALES = 2;

async function acquireUpscaleSlot(): Promise<void> {
  if (activeUpscaleWorkers < MAX_CONCURRENT_UPSCALES) {
    activeUpscaleWorkers += 1;
    return;
  }
  await new Promise<void>((resolve) => {
    upscaleWaitQueue.push(resolve);
  });
  activeUpscaleWorkers += 1;
}

function releaseUpscaleSlot(): void {
  activeUpscaleWorkers = Math.max(0, activeUpscaleWorkers - 1);
  const next = upscaleWaitQueue.shift();
  if (next) next();
}

function pruneStaleUpscaleJobs() {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [id, job] of upscaleJobs.entries()) {
    if (job.createdAt < cutoff && job.status !== 'processing') {
      upscaleJobs.delete(id);
    }
  }
}

async function resolveSafeSourcePath(sourceUrl: string): Promise<string | null> {
  const cleanUrl = sourceUrl.split('?')[0].trim();
  if (cleanUrl.startsWith('/api/uploads/')) {
    const filename = cleanUrl.slice('/api/uploads/'.length);
    if (!SAFE_FILENAME_RE.test(filename)) return null;
    const resolved = path.resolve(UPLOADS_DIR, filename);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep)) return null;
    if (fs.existsSync(resolved)) return resolved;
    const restored = await restoreFileFromCloudStorage(filename, resolved);
    return restored ? resolved : null;
  }
  if (cleanUrl.startsWith('/src/assets/images/')) {
    const filename = cleanUrl.slice('/src/assets/images/'.length);
    if (!SAFE_ASSET_RE.test(filename)) return null;
    const resolved = path.resolve(ASSETS_IMAGES_DIR, filename);
    if (!resolved.startsWith(ASSETS_IMAGES_DIR + path.sep)) return null;
    return fs.existsSync(resolved) ? resolved : null;
  }
  return null;
}

function parseFfmpegTimeSeconds(line: string): number | null {
  const match = /time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(line);
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function pruneStaleUploadSessions() {
  const cutoff = Date.now() - 4 * 60 * 60 * 1000;
  for (const [id, session] of chunkUploadSessions.entries()) {
    if (session.createdAt < cutoff) {
      chunkUploadSessions.delete(id);
      fs.promises.unlink(session.tempPath).catch(() => {});
      fs.promises.unlink(session.metaPath).catch(() => {});
    }
  }
}
const BOOTSTRAPPED_ADMIN_EMAIL = 'jubileefestus@gmail.com';

// Server-side salted scrypt passcode store + HMAC token issuer
interface StoredPasscodeConfig {
  enabled: boolean;
  saltHex: string;
  hashHex: string;
  updatedAt: number;
}

const PASSCODE_FILE_PATH = path.join(UPLOADS_DIR, '.reception_passcode.json');
const PASSCODE_SIGNING_KEY = crypto.randomBytes(32);

function readStoredPasscodeConfig(): StoredPasscodeConfig | null {
  try {
    if (!fs.existsSync(PASSCODE_FILE_PATH)) return null;
    const parsed = JSON.parse(fs.readFileSync(PASSCODE_FILE_PATH, 'utf8')) as StoredPasscodeConfig;
    if (typeof parsed?.enabled !== 'boolean') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeStoredPasscodeConfig(config: StoredPasscodeConfig): void {
  fs.writeFileSync(PASSCODE_FILE_PATH, JSON.stringify(config), 'utf8');
}

function getEnvPasscode(): string {
  return process.env.RECEPTION_PASSCODE?.trim() || '';
}

function getServerPasscodeStatus(): { enabled: boolean; configured: boolean } {
  const envCode = getEnvPasscode();
  if (envCode) {
    return { enabled: true, configured: true };
  }
  const stored = readStoredPasscodeConfig();
  if (!stored) return { enabled: false, configured: false };
  const hasHash = Boolean(stored.saltHex && stored.hashHex);
  return { enabled: stored.enabled && hasHash, configured: hasHash };
}

function verifyPasscodeAgainstServer(candidate: string): boolean {
  const normalized = candidate.trim();
  if (!normalized) return false;
  const envCode = getEnvPasscode();
  if (envCode) {
    const a = Buffer.from(normalized, 'utf8');
    const b = Buffer.from(envCode, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
  const stored = readStoredPasscodeConfig();
  if (!stored || !stored.enabled || !stored.saltHex || !stored.hashHex) return false;
  try {
    const derived = crypto.scryptSync(normalized, Buffer.from(stored.saltHex, 'hex'), 64);
    const expected = Buffer.from(stored.hashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function issuePasscodeToken(uid: string): string {
  const exp = Date.now() + 24 * 60 * 60 * 1000;
  const payload = `${uid}.${exp}`;
  const sig = crypto
    .createHmac('sha256', PASSCODE_SIGNING_KEY)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyPasscodeToken(tokenHeader: unknown, uid: string): boolean {
  if (typeof tokenHeader !== 'string' || !tokenHeader.trim()) return false;
  const parts = tokenHeader.trim().split('.');
  if (parts.length !== 3) return false;
  const [tokenUid, expStr, sig] = parts;
  if (tokenUid !== uid) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const expectedSig = crypto
    .createHmac('sha256', PASSCODE_SIGNING_KEY)
    .update(`${tokenUid}.${expStr}`)
    .digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const VALID_CHAPTERS = ['ceremony', 'cocktail', 'dinner', 'dancing', 'portraits'] as const;
type ValidChapter = (typeof VALID_CHAPTERS)[number];

const CHAPTER_LABELS: Record<string, string> = {
  ceremony: 'Ceremony',
  cocktail: 'Cocktail Hour',
  dinner: 'Dinner',
  dancing: 'First Dance',
  portraits: 'Portraits',
};

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

interface VerifiedAuthContext {
  user: DecodedIdToken;
  token: string;
}

async function verifyBearerUser(req: express.Request): Promise<VerifiedAuthContext | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return null;
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email_verified) return null;
    return { user: decoded, token };
  } catch {
    return null;
  }
}

async function isVerifiedAdminOrCohost(authCtx: VerifiedAuthContext): Promise<boolean> {
  const { user, token } = authCtx;
  if (user.email === BOOTSTRAPPED_ADMIN_EMAIL && user.email_verified) {
    return true;
  }
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(user.uid)) return false;
  try {
    const adminDocUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId
    )}/databases/${encodeURIComponent(firestoreDatabaseId)}/documents/admins/${encodeURIComponent(
      user.uid
    )}`;
    const res = await fetch(adminDocUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function enforceUploadPasscode(
  req: express.Request,
  authCtx: VerifiedAuthContext
): Promise<boolean> {
  const status = getServerPasscodeStatus();
  if (!status.enabled) return true;
  if (verifyPasscodeToken(req.headers['x-reception-passcode-token'], authCtx.user.uid)) {
    return true;
  }
  return await isVerifiedAdminOrCohost(authCtx);
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '35mb' }));

  app.get('/api/passcode/status', (_req, res) => {
    res.json(getServerPasscodeStatus());
  });

  app.post('/api/passcode/configure', async (req, res) => {
    const authCtx = await verifyBearerUser(req);
    if (!authCtx || !(await isVerifiedAdminOrCohost(authCtx))) {
      res.status(403).json({ error: 'Host admin permissions are required.' });
      return;
    }

    const body = req.body as { enabled?: unknown; passcode?: unknown };
    const enabled = Boolean(body?.enabled);
    const plaintext = typeof body?.passcode === 'string' ? body.passcode.trim() : '';

    if (!enabled) {
      const existing = readStoredPasscodeConfig();
      writeStoredPasscodeConfig({
        enabled: false,
        saltHex: existing?.saltHex || '',
        hashHex: existing?.hashHex || '',
        updatedAt: Date.now(),
      });
      res.json(getServerPasscodeStatus());
      return;
    }

    if (plaintext) {
      if (plaintext.length < 2 || plaintext.length > 64) {
        res.status(400).json({ error: 'Passcode must be between 2 and 64 characters.' });
        return;
      }
      const salt = crypto.randomBytes(16);
      const hash = crypto.scryptSync(plaintext, salt, 64);
      writeStoredPasscodeConfig({
        enabled: true,
        saltHex: salt.toString('hex'),
        hashHex: hash.toString('hex'),
        updatedAt: Date.now(),
      });
      res.json(getServerPasscodeStatus());
      return;
    }

    const existing = readStoredPasscodeConfig();
    if (getEnvPasscode() || (existing && existing.saltHex && existing.hashHex)) {
      if (existing) {
        writeStoredPasscodeConfig({
          ...existing,
          enabled: true,
          updatedAt: Date.now(),
        });
      }
      res.json(getServerPasscodeStatus());
      return;
    }

    res.status(400).json({ error: 'Please enter a reception passcode to enable protection.' });
  });

  app.post('/api/passcode/verify', async (req, res) => {
    const authCtx = await verifyBearerUser(req);
    if (!authCtx) {
      res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
      return;
    }

    const status = getServerPasscodeStatus();
    if (!status.enabled) {
      res.json({ valid: true, token: issuePasscodeToken(authCtx.user.uid) });
      return;
    }

    const body = req.body as { passcode?: unknown };
    const candidate = typeof body?.passcode === 'string' ? body.passcode : '';
    if (!verifyPasscodeAgainstServer(candidate)) {
      res.status(403).json({ error: 'Incorrect reception passcode. Check your table card and try again.' });
      return;
    }

    res.json({ valid: true, token: issuePasscodeToken(authCtx.user.uid) });
  });

  app.post(
    '/api/convert/heic',
    express.raw({
      type: [
        'image/heic',
        'image/heif',
        'image/heic-sequence',
        'image/heif-sequence',
        'image/x-heic',
        'image/x-heif',
        'application/octet-stream',
      ],
      limit: MAX_UPLOAD_BYTES,
    }),
    async (req, res) => {
      const authCtx = await verifyBearerUser(req);
      if (!authCtx) {
        res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
        return;
      }

      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: 'Empty HEIC photograph payload.' });
        return;
      }

      try {
        const converted = await heicConvert({
          buffer: req.body,
          format: 'JPEG',
          quality: 0.94,
        });
        const jpegBuffer = await sharp(Buffer.from(converted))
          .rotate()
          .jpeg({ quality: 92, mozjpeg: true })
          .toBuffer();

        res.status(200).type('image/jpeg').send(jpegBuffer);
      } catch {
        res.status(400).json({ error: 'Unable to convert HEIC photograph to JPEG.' });
      }
    }
  );

  app.post(
    '/api/uploads/binary',
    express.raw({
      type: ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'],
      limit: MAX_UPLOAD_BYTES,
    }),
    async (req, res) => {
      const authCtx = await verifyBearerUser(req);
      if (!authCtx) {
        res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
        return;
      }
      if (!(await enforceUploadPasscode(req, authCtx))) {
        res.status(403).json({ error: 'Reception passcode unlock is required before uploading.' });
        return;
      }

      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: 'Invalid or empty image file.' });
        return;
      }

      if (req.body.length > MAX_UPLOAD_BYTES) {
        res.status(413).json({ error: 'Image exceeds 25 MB upload limit.' });
        return;
      }

      const rawType = String(req.headers['content-type'] || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const ext =
        rawType === 'image/png'
          ? 'png'
          : rawType === 'image/webp'
            ? 'webp'
            : 'jpg';

      const filename = `${Date.now()}_${crypto.randomBytes(8).toString('hex')}.${ext}`;
      const targetPath = path.join(UPLOADS_DIR, filename);
      await fs.promises.writeFile(targetPath, req.body);
      await mirrorFileToCloudStorage(filename, targetPath);

      res.status(201).json({ url: `/api/uploads/${filename}` });
    }
  );

  app.post(
    '/api/uploads/audio',
    express.raw({
      type: [
        'audio/mpeg',
        'audio/mp3',
        'audio/x-mpeg',
        'audio/x-mpeg-3',
        'audio/mp4',
        'audio/x-m4a',
        'audio/m4a',
        'audio/aac',
        'audio/wav',
        'audio/x-wav',
        'audio/ogg',
        'application/octet-stream',
      ],
      limit: MAX_AUDIO_BYTES,
    }),
    async (req, res) => {
      const authCtx = await verifyBearerUser(req);
      if (!authCtx || !(await isVerifiedAdminOrCohost(authCtx))) {
        res.status(401).json({ error: 'Authentication with a verified Google host account is required.' });
        return;
      }

      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: 'Invalid or empty audio file.' });
        return;
      }

      if (req.body.length > MAX_AUDIO_BYTES) {
        res.status(413).json({ error: 'Audio file exceeds 40 MB upload limit.' });
        return;
      }

      const rawType = String(req.headers['content-type'] || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const hintName = String(req.headers['x-audio-filename'] || '').trim().toLowerCase();
      let ext = AUDIO_CONTENT_TYPE_MAP[rawType];
      if (!ext) {
        if (hintName.endsWith('.mp3')) ext = 'mp3';
        else if (hintName.endsWith('.m4a')) ext = 'm4a';
        else if (hintName.endsWith('.aac')) ext = 'aac';
        else if (hintName.endsWith('.wav')) ext = 'wav';
        else if (hintName.endsWith('.ogg')) ext = 'ogg';
      }

      if (!ext) {
        res.status(400).json({ error: 'Please upload an MP3, M4A, AAC, WAV, or OGG audio file.' });
        return;
      }

      const filename = `aud_${Date.now()}_${crypto.randomBytes(8).toString('hex')}.${ext}`;
      const targetPath = path.join(UPLOADS_DIR, filename);
      await fs.promises.writeFile(targetPath, req.body);
      await mirrorFileToCloudStorage(filename, targetPath);

      res.status(201).json({ url: `/api/uploads/${filename}` });
    }
  );

  app.post('/api/uploads', async (req, res) => {
    const authCtx = await verifyBearerUser(req);
    if (!authCtx) {
      res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
      return;
    }
    if (!(await enforceUploadPasscode(req, authCtx))) {
      res.status(403).json({ error: 'Reception passcode unlock is required before uploading.' });
      return;
    }

    const body = req.body as { dataUrl?: unknown };
    if (typeof body?.dataUrl !== 'string') {
      res.status(400).json({ error: 'Invalid image payload.' });
      return;
    }

    const match = DATA_URL_RE.exec(body.dataUrl);
    if (!match) {
      res.status(400).json({ error: 'Only JPEG, PNG, and WebP images are supported.' });
      return;
    }

    const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) {
      res.status(413).json({ error: 'Image exceeds 25 MB upload limit.' });
      return;
    }

    const filename = `${Date.now()}_${crypto.randomBytes(8).toString('hex')}.${ext}`;
    const targetPath = path.join(UPLOADS_DIR, filename);
    await fs.promises.writeFile(targetPath, buffer);
    await mirrorFileToCloudStorage(filename, targetPath);

    res.status(201).json({ url: `/api/uploads/${filename}` });
  });

  app.post('/api/uploads/video/init', async (req, res) => {
    const authCtx = await verifyBearerUser(req);
    if (!authCtx) {
      res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
      return;
    }
    if (!(await enforceUploadPasscode(req, authCtx))) {
      res.status(403).json({ error: 'Reception passcode unlock is required before uploading.' });
      return;
    }
    const user = authCtx.user;

    pruneStaleUploadSessions();

    const body = req.body as { contentType?: unknown; totalBytes?: unknown };
    const contentType =
      typeof body?.contentType === 'string'
        ? body.contentType.split(';')[0].trim().toLowerCase()
        : '';
    const ext = VIDEO_CONTENT_TYPE_MAP[contentType];
    if (!ext) {
      res.status(400).json({ error: 'Only MP4, WebM, and MOV videos are supported.' });
      return;
    }

    const totalBytes = typeof body?.totalBytes === 'number' ? body.totalBytes : 0;
    if (!Number.isFinite(totalBytes) || totalBytes <= 0 || totalBytes > MAX_VIDEO_BYTES) {
      res.status(413).json({ error: 'Invalid video file size.' });
      return;
    }

    const uploadId = `vid_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
    const finalFilename = `${Date.now()}_${crypto.randomBytes(8).toString('hex')}.${ext}`;
    const tempPath = path.join(UPLOADS_DIR, `.part_${uploadId}`);
    const metaPath = path.join(UPLOADS_DIR, `.part_${uploadId}.meta.json`);
    await fs.promises.writeFile(tempPath, Buffer.alloc(0));

    const session: ChunkUploadSession = {
      uploadId,
      uid: user.uid,
      ext,
      tempPath,
      metaPath,
      finalFilename,
      totalBytes,
      receivedChunks: {},
      createdAt: Date.now(),
    };
    chunkUploadSessions.set(uploadId, session);
    await persistSessionMeta(session);

    res.status(201).json({ uploadId });
  });

  app.post(
    '/api/uploads/video/chunk',
    express.raw({
      type: 'application/octet-stream',
      limit: MAX_VIDEO_CHUNK_BYTES,
    }),
    async (req, res) => {
      const authCtx = await verifyBearerUser(req);
      if (!authCtx) {
        res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
        return;
      }
      const user = authCtx.user;

      const uploadId = String(req.headers['x-upload-id'] || '').trim();
      const chunkIndex = Number(req.headers['x-chunk-index']);
      const chunkOffsetHeader = Number(req.headers['x-chunk-offset']);
      const session = await loadChunkSession(uploadId);
      if (!session || session.uid !== user.uid) {
        res.status(404).json({ error: 'Upload session not found.' });
        return;
      }

      if (!Number.isInteger(chunkIndex) || chunkIndex < 0) {
        res.status(400).json({ error: 'Invalid video chunk index.' });
        return;
      }

      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: 'Empty video chunk.' });
        return;
      }

      const chunkKey = String(chunkIndex);
      if (session.receivedChunks[chunkKey] === req.body.length) {
        res.json({ receivedBytes: computeSessionReceivedBytes(session), duplicate: true });
        return;
      }

      const writeOffset =
        Number.isInteger(chunkOffsetHeader) && chunkOffsetHeader >= 0
          ? chunkOffsetHeader
          : computeSessionReceivedBytes(session);

      if (writeOffset + req.body.length > session.totalBytes) {
        res.status(413).json({ error: 'Uploaded data exceeds declared video size.' });
        return;
      }

      const handle = await fs.promises.open(session.tempPath, 'r+');
      try {
        await handle.write(req.body, 0, req.body.length, writeOffset);
      } finally {
        await handle.close();
      }

      session.receivedChunks[chunkKey] = req.body.length;
      await persistSessionMeta(session);

      res.json({ receivedBytes: computeSessionReceivedBytes(session) });
    }
  );

  app.post('/api/uploads/video/complete', async (req, res) => {
    const authCtx = await verifyBearerUser(req);
    if (!authCtx) {
      res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
      return;
    }
    const user = authCtx.user;

    const body = req.body as { uploadId?: unknown };
    const uploadId = typeof body?.uploadId === 'string' ? body.uploadId.trim() : '';
    const session = await loadChunkSession(uploadId);
    if (!session || session.uid !== user.uid) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }

    const receivedBytes = computeSessionReceivedBytes(session);
    const stat = await fs.promises.stat(session.tempPath).catch(() => null);
    if (!stat || receivedBytes !== session.totalBytes || stat.size !== session.totalBytes) {
      res.status(400).json({ error: 'Video upload is incomplete.' });
      return;
    }

    const targetPath = path.join(UPLOADS_DIR, session.finalFilename);
    await fs.promises.rename(session.tempPath, targetPath);
    fs.promises.unlink(session.metaPath).catch(() => {});
    chunkUploadSessions.delete(uploadId);
    await mirrorFileToCloudStorage(session.finalFilename, targetPath);

    res.status(201).json({ url: `/api/uploads/${session.finalFilename}` });
  });

  app.post('/api/uploads/video', async (req, res) => {
    const authCtx = await verifyBearerUser(req);
    if (!authCtx) {
      res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
      return;
    }
    if (!(await enforceUploadPasscode(req, authCtx))) {
      res.status(403).json({ error: 'Reception passcode unlock is required before uploading.' });
      return;
    }

    const contentType = String(req.headers['content-type'] || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    const ext = VIDEO_CONTENT_TYPE_MAP[contentType];
    if (!ext) {
      res.status(400).json({ error: 'Only MP4, WebM, and MOV videos are supported.' });
      return;
    }

    const filename = `${Date.now()}_${crypto.randomBytes(8).toString('hex')}.${ext}`;
    const targetPath = path.join(UPLOADS_DIR, filename);
    const writeStream = fs.createWriteStream(targetPath);
    let totalBytes = 0;
    let aborted = false;

    const cleanup = () => {
      writeStream.destroy();
      fs.promises.unlink(targetPath).catch(() => {});
    };

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_VIDEO_BYTES && !aborted) {
        aborted = true;
        cleanup();
        if (!res.headersSent) {
          res.status(413).json({ error: 'Video exceeds maximum supported upload size.' });
        }
        req.destroy();
      }
    });

    req.on('aborted', () => {
      aborted = true;
      cleanup();
    });

    writeStream.on('error', () => {
      if (!aborted) {
        aborted = true;
        cleanup();
        if (!res.headersSent) {
          res.status(500).json({ error: 'Failed to store video upload.' });
        }
      }
    });

    writeStream.on('finish', () => {
      if (aborted) return;
      if (totalBytes === 0) {
        fs.promises.unlink(targetPath).catch(() => {});
        if (!res.headersSent) {
          res.status(400).json({ error: 'Empty video payload.' });
        }
        return;
      }
      void mirrorFileToCloudStorage(filename, targetPath).finally(() => {
        if (!res.headersSent) {
          res.status(201).json({ url: `/api/uploads/${filename}` });
        }
      });
    });

    req.pipe(writeStream);
  });

  app.get('/api/uploads/:filename', async (req, res) => {
    const { filename } = req.params;
    if (!SAFE_FILENAME_RE.test(filename)) {
      res.status(400).json({ error: 'Invalid filename.' });
      return;
    }

    const targetPath = path.join(UPLOADS_DIR, filename);
    if (!fs.existsSync(targetPath)) {
      const restored = await restoreFileFromCloudStorage(filename, targetPath);
      if (!restored) {
        res.status(404).json({ error: 'Media file not found.' });
        return;
      }
    }

    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Accept-Ranges', 'bytes');
    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    }
    res.sendFile(targetPath);
  });

  app.delete('/api/uploads/:filename', async (req, res) => {
    const authCtx = await verifyBearerUser(req);
    if (!authCtx || !(await isVerifiedAdminOrCohost(authCtx))) {
      res.status(403).json({ error: 'Host admin consent required to remove stored media.' });
      return;
    }

    const { filename } = req.params;
    if (!SAFE_FILENAME_RE.test(filename)) {
      res.status(400).json({ error: 'Invalid filename.' });
      return;
    }

    const targetPath = path.join(UPLOADS_DIR, filename);
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
    await removeFileFromCloudStorage(filename);

    res.json({ deleted: true });
  });

  app.post('/api/upscale', async (req, res) => {
    const authCtx = await verifyBearerUser(req);
    if (!authCtx) {
      res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
      return;
    }
    const user = authCtx.user;

    pruneStaleUpscaleJobs();

    const body = req.body as {
      sourceUrl?: unknown;
      mediaType?: unknown;
      targetPreset?: unknown;
    };

    const sourceUrl = typeof body?.sourceUrl === 'string' ? body.sourceUrl.trim() : '';
    const mediaType = body?.mediaType === 'video' ? 'video' : 'photo';
    const targetPreset = body?.targetPreset === 'hd' ? 'hd' : 'uhd';

    const sourcePath = await resolveSafeSourcePath(sourceUrl);
    if (!sourcePath) {
      res.status(404).json({ error: 'Source media file was not found on the server.' });
      return;
    }

    if (mediaType === 'photo') {
      await acquireUpscaleSlot();
      try {
        const orientedBuffer = await sharp(sourcePath).rotate().toBuffer();
        const meta = await sharp(orientedBuffer).metadata();
        const origW = meta.width || 1600;
        const origH = meta.height || 1200;
        const origMax = Math.max(origW, origH);

        const desiredMax = targetPreset === 'uhd' ? 3840 : 2560;
        const targetLong = Math.min(4096, Math.max(origMax, Math.min(desiredMax, Math.max(2560, Math.round(origMax * 2)))));
        const scale = targetLong / Math.max(1, origMax);
        const targetW = Math.max(1, Math.round(origW * scale));
        const targetH = Math.max(1, Math.round(origH * scale));

        const outFilename = `uhd_${Date.now()}_${crypto.randomBytes(8).toString('hex')}.jpg`;
        const outPath = path.join(UPLOADS_DIR, outFilename);

        const info = await sharp(orientedBuffer)
          .resize({
            width: targetW,
            height: targetH,
            fit: 'inside',
            kernel: sharp.kernel.lanczos3,
            withoutEnlargement: false,
          })
          .sharpen({
            sigma: 1.05,
            m1: 0.75,
            m2: 1.65,
            x1: 2,
            y2: 10,
            y3: 20,
          })
          .jpeg({
            quality: 96,
            chromaSubsampling: '4:4:4',
            mozjpeg: true,
          })
          .toFile(outPath);

        await mirrorFileToCloudStorage(outFilename, outPath);

        const finalW = info.width || targetW;
        const finalH = info.height || targetH;
        const qualityTier: 'hd_upscaled' | 'uhd_4k' =
          Math.max(finalW, finalH) >= 3200 ? 'uhd_4k' : 'hd_upscaled';

        const jobId = `ups_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
        const job: UpscaleJob = {
          id: jobId,
          uid: user.uid,
          mediaType: 'photo',
          status: 'done',
          progress: 100,
          url: `/api/uploads/${outFilename}`,
          width: finalW,
          height: finalH,
          originalWidth: origW,
          originalHeight: origH,
          qualityTier,
          createdAt: Date.now(),
        };
        upscaleJobs.set(jobId, job);

        res.status(201).json(job);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Unable to upscale photograph.',
        });
      } finally {
        releaseUpscaleSlot();
      }
      return;
    }

    // Video upscaling via ffmpeg + ffprobe
    try {
      const { stdout } = await execFileAsync('ffprobe', [
        '-v',
        'quiet',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        sourcePath,
      ]);

      const parsed = JSON.parse(stdout) as {
        format?: { duration?: string };
        streams?: Array<{
          codec_type?: string;
          width?: number;
          height?: number;
          duration?: string;
        }>;
      };

      const videoStream = parsed.streams?.find((s) => s.codec_type === 'video');
      if (!videoStream || !videoStream.width || !videoStream.height) {
        res.status(400).json({ error: 'Unable to read video dimensions for upscaling.' });
        return;
      }

      const hasAudio = Boolean(parsed.streams?.some((s) => s.codec_type === 'audio'));
      const origW = Number(videoStream.width);
      const origH = Number(videoStream.height);
      const origMax = Math.max(origW, origH);
      const durationSec = Number(parsed.format?.duration || videoStream.duration || 0);

      // Use up to 4K (3840px) for clips <= 20s and 2.5K QHD (2560px) for longer reels so encoding stays responsive
      const maxEdgeCap =
        targetPreset === 'uhd' ? (durationSec > 20 ? 2560 : 3840) : 1920;
      const desiredLong = Math.min(maxEdgeCap, Math.max(origMax, Math.min(maxEdgeCap, Math.max(1920, origMax * 2))));
      const scaleFactor = desiredLong / Math.max(1, origMax);

      // Ensure strictly even dimensions for H.264 yuv420p
      const targetW = Math.max(2, Math.round((origW * scaleFactor) / 2) * 2);
      const targetH = Math.max(2, Math.round((origH * scaleFactor) / 2) * 2);
      const qualityTier: 'hd_upscaled' | 'uhd_4k' =
        Math.max(targetW, targetH) >= 3200 ? 'uhd_4k' : 'hd_upscaled';

      const outFilename = `uhd_${Date.now()}_${crypto.randomBytes(8).toString('hex')}.mp4`;
      const outPath = path.join(UPLOADS_DIR, outFilename);
      const jobId = `ups_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;

      const job: UpscaleJob = {
        id: jobId,
        uid: user.uid,
        mediaType: 'video',
        status: 'processing',
        progress: 4,
        width: targetW,
        height: targetH,
        originalWidth: origW,
        originalHeight: origH,
        qualityTier,
        createdAt: Date.now(),
      };
      upscaleJobs.set(jobId, job);

      const vfChain = [
        `scale=${targetW}:${targetH}:flags=lanczos+accurate_rnd+full_chroma_int`,
        'hqdn3d=1.2:1.0:2.5:2.0',
        'unsharp=5:5:0.65:5:5:0.0',
      ].join(',');

      const ffmpegArgs = [
        '-y',
        '-i',
        sourcePath,
        '-vf',
        vfChain,
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '17',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        ...(hasAudio ? ['-c:a', 'aac', '-b:a', '256k'] : ['-an']),
        outPath,
      ];

      const proc = spawn('ffmpeg', ffmpegArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderrTail = '';

      proc.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderrTail = (stderrTail + text).slice(-2000);
        if (durationSec > 0) {
          const secs = parseFfmpegTimeSeconds(text);
          if (secs !== null) {
            const pct = Math.min(97, Math.max(5, Math.round((secs / durationSec) * 100)));
            job.progress = pct;
          }
        }
      });

      proc.on('error', (err) => {
        job.status = 'error';
        job.error = err.message || 'Video upscaler process failed.';
        fs.promises.unlink(outPath).catch(() => {});
      });

      proc.on('close', (code) => {
        if (code === 0 && fs.existsSync(outPath)) {
          void mirrorFileToCloudStorage(outFilename, outPath).finally(() => {
            job.status = 'done';
            job.progress = 100;
            job.url = `/api/uploads/${outFilename}`;
          });
        } else {
          job.status = 'error';
          job.error = 'Video upscaling failed during encoding.';
          fs.promises.unlink(outPath).catch(() => {});
        }
      });

      res.status(202).json(job);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to start video upscaling.',
      });
    }
  });

  app.get('/api/upscale/status/:jobId', async (req, res) => {
    const authCtx = await verifyBearerUser(req);
    if (!authCtx) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const user = authCtx.user;

    const jobId = String(req.params.jobId || '').trim();
    const job = upscaleJobs.get(jobId);
    if (!job || job.uid !== user.uid) {
      res.status(404).json({ error: 'Upscale job not found.' });
      return;
    }

    res.json(job);
  });

  app.post('/api/optimize-video', async (req, res) => {
    const authCtx = await verifyBearerUser(req);
    if (!authCtx) {
      res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
      return;
    }

    const body = req.body as { sourceUrl?: unknown; maxBytes?: unknown };
    const sourceUrl = typeof body?.sourceUrl === 'string' ? body.sourceUrl.trim() : '';
    const requestedMax =
      typeof body?.maxBytes === 'number' && Number.isFinite(body.maxBytes)
        ? Math.min(23 * 1024 * 1024, Math.max(4 * 1024 * 1024, Math.round(body.maxBytes)))
        : 18 * 1024 * 1024;

    const sourcePath = await resolveSafeSourcePath(sourceUrl);
    if (!sourcePath) {
      res.status(404).json({ error: 'Source video file was not found on the server.' });
      return;
    }

    await acquireUpscaleSlot();
    const outFilename = `opt_${Date.now()}_${crypto.randomBytes(8).toString('hex')}.mp4`;
    const outPath = path.join(UPLOADS_DIR, outFilename);
    try {
      const { stdout } = await execFileAsync('ffprobe', [
        '-v',
        'quiet',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        sourcePath,
      ]);

      const parsed = JSON.parse(stdout) as {
        format?: { duration?: string };
        streams?: Array<{
          codec_type?: string;
          width?: number;
          height?: number;
          duration?: string;
        }>;
      };

      const videoStream = parsed.streams?.find((s) => s.codec_type === 'video');
      if (!videoStream || !videoStream.width || !videoStream.height) {
        res.status(400).json({ error: 'Unable to read video dimensions.' });
        return;
      }

      const hasAudio = Boolean(parsed.streams?.some((s) => s.codec_type === 'audio'));
      const origW = Number(videoStream.width);
      const origH = Number(videoStream.height);
      const origMax = Math.max(origW, origH);
      const durationSec = Math.max(1, Number(parsed.format?.duration || videoStream.duration || 10));

      const maxEdge = durationSec > 45 ? 960 : 1280;
      const scaleFactor = origMax > maxEdge ? maxEdge / origMax : 1;
      const targetW = Math.max(2, Math.round((origW * scaleFactor) / 2) * 2);
      const targetH = Math.max(2, Math.round((origH * scaleFactor) / 2) * 2);

      const audioBitrateKbps = hasAudio ? 96 : 0;
      const totalBitrateKbps = Math.floor((requestedMax * 8 * 0.88) / durationSec / 1000);
      const videoBitrateKbps = Math.min(2600, Math.max(320, totalBitrateKbps - audioBitrateKbps));

      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-i',
          sourcePath,
          '-vf',
          `scale=${targetW}:${targetH}:flags=lanczos`,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-b:v',
          `${videoBitrateKbps}k`,
          '-maxrate',
          `${Math.round(videoBitrateKbps * 1.25)}k`,
          '-bufsize',
          `${videoBitrateKbps * 2}k`,
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          ...(hasAudio ? ['-c:a', 'aac', '-b:a', `${audioBitrateKbps}k`] : ['-an']),
          outPath,
        ],
        { timeout: 180_000 }
      );

      const stat = await fs.promises.stat(outPath);
      res.json({
        url: `/api/uploads/${outFilename}`,
        width: targetW,
        height: targetH,
        durationSeconds: Math.min(3600, Math.round(durationSec)),
        byteSize: stat.size,
      });
    } catch (err) {
      await fs.promises.unlink(outPath).catch(() => {});
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to optimize wedding video.',
      });
    } finally {
      releaseUpscaleSlot();
    }
  });

  app.post('/api/caption', async (req, res) => {
    const authCtx = await verifyBearerUser(req);
    if (!authCtx) {
      res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured. Please check Settings > Secrets.',
      });
      return;
    }

    const body = req.body as {
      dataUrl?: unknown;
      chapter?: unknown;
      albumTitle?: unknown;
      albumSubtitle?: unknown;
      tone?: unknown;
    };

    if (typeof body?.dataUrl !== 'string') {
      res.status(400).json({ error: 'Invalid photograph payload.' });
      return;
    }

    const match = DATA_URL_RE.exec(body.dataUrl);
    if (!match) {
      res.status(400).json({ error: 'Only JPEG, PNG, and WebP images are supported.' });
      return;
    }

    const imageBuffer = Buffer.from(match[2], 'base64');
    if (imageBuffer.length === 0 || imageBuffer.length > MAX_CAPTION_BYTES) {
      res.status(413).json({ error: 'Photograph exceeds 5 MB analysis limit.' });
      return;
    }

    const mimeType = `image/${match[1]}`;
    const rawChapter = typeof body.chapter === 'string' ? body.chapter.trim() : '';
    const chapterLabel = CHAPTER_LABELS[rawChapter] || 'Wedding Celebration';
    const rawTone = typeof body.tone === 'string' ? body.tone.trim().toLowerCase() : 'witty';
    const tone =
      rawTone === 'romantic' || rawTone === 'candid' ? rawTone : 'witty';
    const albumTitle =
      typeof body.albumTitle === 'string' && body.albumTitle.trim()
        ? body.albumTitle.trim().slice(0, 120)
        : 'Faith & Simon';
    const albumSubtitle =
      typeof body.albumSubtitle === 'string' && body.albumSubtitle.trim()
        ? body.albumSubtitle.trim().slice(0, 200)
        : 'Villa Cortona · September 19, 2026';

    const toneGuidance =
      tone === 'romantic'
        ? 'Tone: Warm, poetic, and deeply heartfelt with editorial elegance.'
        : tone === 'candid'
          ? 'Tone: Breezy, authentic, documentary-style humor capturing unscripted wedding joy.'
          : 'Tone: Clever, charming, and genuinely witty wedding captions—playful wordplay, lighthearted humor, and sharp visual observations tailored to what is actually happening in this photo (no cheesy clichés or cringe puns).';

    const imagePart = {
      inlineData: {
        mimeType,
        data: match[2],
      },
    };

    const textPart = {
      text: [
        `Wedding Album: ${albumTitle} (${albumSubtitle}).`,
        `Current Selected Chapter: ${chapterLabel}.`,
        toneGuidance,
        'Analyze the specific details in this wedding photograph (expressions, outfits, drinks, dancing, decor, setting) and return structured JSON with:',
        '- captions: 3 distinct, creative wedding album caption options (8 to 24 words each, max 200 chars, no hashtags, emojis, or quotation marks). Make option 1 the sharpest crowd-pleaser.',
        '- chapter: best matching wedding chapter key from ceremony, cocktail, dinner, dancing, or portraits.',
        '- tags: 1 to 3 concise scene or moment keywords (never invented personal names).',
      ].join('\n'),
    };

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts: [imagePart, textPart] },
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              captions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description:
                  'Exactly 3 distinct wedding album caption options tailored to visible details in the photo (8 to 24 words each, no hashtags, emojis, or surrounding quotes).',
              },
              chapter: {
                type: Type.STRING,
                description:
                  'Best matching wedding chapter key: ceremony, cocktail, dinner, dancing, or portraits.',
              },
              tags: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description:
                  '1 to 3 short descriptive scene or moment keywords (2 to 3 words each, e.g. Vow Exchange, Champagne Toast, Cake Cutting, First Dance). Do not invent names.',
              },
            },
            required: ['captions', 'chapter', 'tags'],
          },
          systemInstruction:
            'You are a sharp, witty editorial wedding photographer and caption writer. Look closely at what is happening in the photograph and write 3 distinct, natural wedding captions grounded in the visual scene (no hashtags, emojis, or quotation marks), plus the single best chapter key ("ceremony", "cocktail", "dinner", "dancing", or "portraits") and 1 to 3 concise scene keywords without inventing guest names.',
        },
      });

      const rawText = (response.text ?? '').trim();
      let parsed: { captions?: unknown; caption?: unknown; chapter?: unknown; tags?: unknown } = {};
      try {
        parsed = JSON.parse(rawText) as {
          captions?: unknown;
          caption?: unknown;
          chapter?: unknown;
          tags?: unknown;
        };
      } catch {
        parsed = { captions: [rawText] };
      }

      const normalizeCaption = (val: unknown): string =>
        typeof val === 'string'
          ? val
              .replace(/^["'“”]+|["'“”]+$/g, '')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 400)
          : '';

      const rawCandidates = [
        ...(Array.isArray(parsed.captions) ? parsed.captions : []),
        ...(typeof parsed.caption === 'string' ? [parsed.caption] : []),
      ]
        .map(normalizeCaption)
        .filter(Boolean);

      const cleanedCaptions: string[] = [];
      const seenCaptions = new Set<string>();
      for (const candidate of rawCandidates) {
        const key = candidate.toLowerCase();
        if (!seenCaptions.has(key)) {
          seenCaptions.add(key);
          cleanedCaptions.push(candidate);
        }
        if (cleanedCaptions.length >= 3) break;
      }

      if (cleanedCaptions.length === 0) {
        res.status(502).json({ error: 'Could not generate a caption for this photograph.' });
        return;
      }

      const candidateChapter =
        typeof parsed.chapter === 'string' ? parsed.chapter.trim().toLowerCase() : '';
      const fallbackChapter: ValidChapter = VALID_CHAPTERS.includes(rawChapter as ValidChapter)
        ? (rawChapter as ValidChapter)
        : 'ceremony';
      const detectedChapter: ValidChapter = VALID_CHAPTERS.includes(
        candidateChapter as ValidChapter
      )
        ? (candidateChapter as ValidChapter)
        : fallbackChapter;

      const cleanTags = Array.isArray(parsed.tags)
        ? parsed.tags
            .filter((t): t is string => typeof t === 'string')
            .map((t) => t.replace(/^#/, '').replace(/\s+/g, ' ').trim().slice(0, 50))
            .filter(Boolean)
            .slice(0, 3)
        : [];

      res.json({
        caption: cleanedCaptions[0],
        captions: cleanedCaptions,
        tone,
        chapter: detectedChapter,
        tags: cleanTags,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Gemini caption generation failed.';
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : 502;
      if (status === 400 || status === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(message)) {
        res.status(status).json({
          error: 'Unable to verify the Gemini API key. Please check Settings > Secrets.',
        });
        return;
      }
      if (status === 429 || /RESOURCE_EXHAUSTED/i.test(message)) {
        res.status(429).json({
          error: 'Caption rate limit reached. Please wait a moment and try again.',
        });
        return;
      }
      res.status(502).json({ error: message });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use(
    '/api',
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const errObj = err as { type?: string; status?: number; statusCode?: number; message?: string };
      if (errObj?.type === 'entity.too.large' || errObj?.status === 413 || errObj?.statusCode === 413) {
        res.status(413).json({ error: 'Uploaded file or payload exceeds the maximum size limit.' });
        return;
      }
      if (errObj?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
        res.status(400).json({ error: 'Invalid JSON request payload.' });
        return;
      }
      const status =
        typeof errObj?.status === 'number' && errObj.status >= 400 && errObj.status < 600
          ? errObj.status
          : 500;
      res.status(status).json({
        error: status >= 500 ? 'Internal server error.' : errObj?.message || 'Request failed.',
      });
    }
  );

  const httpServer = http.createServer(app);
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 120_000;
  httpServer.keepAliveTimeout = 65_000;

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: { server: httpServer },
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const PORT = 3000;
  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Wedding album server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
