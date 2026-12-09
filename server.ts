import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import express from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { createServer as createViteServer } from 'vite';

const firebaseConfigPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8')) as {
  projectId: string;
};

const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const SAFE_FILENAME_RE = /^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp|mp4|webm|mov)$/;
const DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB safety ceiling
const MAX_VIDEO_CHUNK_BYTES = 8 * 1024 * 1024;
const VIDEO_CONTENT_TYPE_MAP: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};

interface ChunkUploadSession {
  uid: string;
  ext: string;
  tempPath: string;
  finalFilename: string;
  totalBytes: number;
  receivedBytes: number;
  nextChunkIndex: number;
  createdAt: number;
}

const chunkUploadSessions = new Map<string, ChunkUploadSession>();

function pruneStaleUploadSessions() {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [id, session] of chunkUploadSessions.entries()) {
    if (session.createdAt < cutoff) {
      chunkUploadSessions.delete(id);
      fs.promises.unlink(session.tempPath).catch(() => {});
    }
  }
}
const BOOTSTRAPPED_ADMIN_EMAIL = 'jubileefestus@gmail.com';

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

async function verifyBearerUser(req: express.Request) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return null;
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email_verified) return null;
    return decoded;
  } catch {
    return null;
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '7mb' }));

  app.post('/api/uploads', async (req, res) => {
    const user = await verifyBearerUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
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
      res.status(413).json({ error: 'Compressed image exceeds 5 MB limit.' });
      return;
    }

    const filename = `${Date.now()}_${crypto.randomBytes(8).toString('hex')}.${ext}`;
    const targetPath = path.join(UPLOADS_DIR, filename);
    fs.writeFileSync(targetPath, buffer);

    res.status(201).json({ url: `/api/uploads/${filename}` });
  });

  app.post('/api/uploads/video/init', async (req, res) => {
    const user = await verifyBearerUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
      return;
    }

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
    fs.writeFileSync(tempPath, Buffer.alloc(0));

    chunkUploadSessions.set(uploadId, {
      uid: user.uid,
      ext,
      tempPath,
      finalFilename,
      totalBytes,
      receivedBytes: 0,
      nextChunkIndex: 0,
      createdAt: Date.now(),
    });

    res.status(201).json({ uploadId });
  });

  app.post(
    '/api/uploads/video/chunk',
    express.raw({
      type: 'application/octet-stream',
      limit: MAX_VIDEO_CHUNK_BYTES,
    }),
    async (req, res) => {
      const user = await verifyBearerUser(req);
      if (!user) {
        res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
        return;
      }

      const uploadId = String(req.headers['x-upload-id'] || '').trim();
      const chunkIndex = Number(req.headers['x-chunk-index']);
      const session = chunkUploadSessions.get(uploadId);
      if (!session || session.uid !== user.uid) {
        res.status(404).json({ error: 'Upload session not found.' });
        return;
      }

      if (!Number.isInteger(chunkIndex) || chunkIndex !== session.nextChunkIndex) {
        res.status(409).json({ error: 'Out-of-order video chunk.' });
        return;
      }

      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: 'Empty video chunk.' });
        return;
      }

      if (session.receivedBytes + req.body.length > session.totalBytes) {
        res.status(413).json({ error: 'Uploaded data exceeds declared video size.' });
        return;
      }

      await fs.promises.appendFile(session.tempPath, req.body);
      session.receivedBytes += req.body.length;
      session.nextChunkIndex += 1;

      res.json({ receivedBytes: session.receivedBytes });
    }
  );

  app.post('/api/uploads/video/complete', async (req, res) => {
    const user = await verifyBearerUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
      return;
    }

    const body = req.body as { uploadId?: unknown };
    const uploadId = typeof body?.uploadId === 'string' ? body.uploadId.trim() : '';
    const session = chunkUploadSessions.get(uploadId);
    if (!session || session.uid !== user.uid) {
      res.status(404).json({ error: 'Upload session not found.' });
      return;
    }

    if (session.receivedBytes <= 0 || session.receivedBytes !== session.totalBytes) {
      res.status(400).json({ error: 'Video upload is incomplete.' });
      return;
    }

    const targetPath = path.join(UPLOADS_DIR, session.finalFilename);
    await fs.promises.rename(session.tempPath, targetPath);
    chunkUploadSessions.delete(uploadId);

    res.status(201).json({ url: `/api/uploads/${session.finalFilename}` });
  });

  app.post('/api/uploads/video', async (req, res) => {
    const user = await verifyBearerUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication with a verified Google account is required.' });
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
      if (!res.headersSent) {
        res.status(201).json({ url: `/api/uploads/${filename}` });
      }
    });

    req.pipe(writeStream);
  });

  app.get('/api/uploads/:filename', (req, res) => {
    const { filename } = req.params;
    if (!SAFE_FILENAME_RE.test(filename)) {
      res.status(400).json({ error: 'Invalid filename.' });
      return;
    }

    const targetPath = path.join(UPLOADS_DIR, filename);
    if (!fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Photo not found.' });
      return;
    }

    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    }
    res.sendFile(targetPath);
  });

  app.delete('/api/uploads/:filename', async (req, res) => {
    const user = await verifyBearerUser(req);
    if (!user || user.email !== BOOTSTRAPPED_ADMIN_EMAIL) {
      res.status(403).json({ error: 'Admin consent required to remove stored media.' });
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

    res.json({ deleted: true });
  });

  app.post('/api/caption', async (req, res) => {
    const user = await verifyBearerUser(req);
    if (!user) {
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
    if (imageBuffer.length === 0 || imageBuffer.length > MAX_UPLOAD_BYTES) {
      res.status(413).json({ error: 'Photograph exceeds 5 MB analysis limit.' });
      return;
    }

    const mimeType = `image/${match[1]}`;
    const rawChapter = typeof body.chapter === 'string' ? body.chapter.trim() : '';
    const chapterLabel = CHAPTER_LABELS[rawChapter] || 'Wedding Celebration';
    const albumTitle =
      typeof body.albumTitle === 'string' && body.albumTitle.trim()
        ? body.albumTitle.trim().slice(0, 120)
        : 'Faith & Simon';
    const albumSubtitle =
      typeof body.albumSubtitle === 'string' && body.albumSubtitle.trim()
        ? body.albumSubtitle.trim().slice(0, 200)
        : 'Villa Cortona · September 19, 2026';

    const imagePart = {
      inlineData: {
        mimeType,
        data: match[2],
      },
    };

    const textPart = {
      text: [
        `Wedding Album Theme: ${albumTitle} (${albumSubtitle}).`,
        `Current Selected Chapter: ${chapterLabel}.`,
        'Analyze this wedding photograph and return structured JSON with:',
        '- caption: one evocative, heartfelt wedding album caption inspired by the scene and wedding theme.',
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
              caption: {
                type: Type.STRING,
                description:
                  'One warm, romantic or candid wedding album caption (10 to 28 words, max 240 characters, no hashtags or quotes).',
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
            required: ['caption', 'chapter', 'tags'],
          },
          systemInstruction:
            'You are an editorial wedding photographer and album curator. Analyze the wedding photograph and return strict JSON containing a natural caption (10 to 28 words, max 240 chars, no hashtags, emojis, or surrounding quotation marks), the single best chapter key ("ceremony", "cocktail", "dinner", "dancing", or "portraits"), and 1 to 3 concise scene keywords without inventing guest names.',
        },
      });

      const rawText = (response.text ?? '').trim();
      let parsed: { caption?: unknown; chapter?: unknown; tags?: unknown } = {};
      try {
        parsed = JSON.parse(rawText) as {
          caption?: unknown;
          chapter?: unknown;
          tags?: unknown;
        };
      } catch {
        parsed = { caption: rawText };
      }

      const rawCaption = typeof parsed.caption === 'string' ? parsed.caption : '';
      const cleanedCaption = rawCaption
        .replace(/^["'“”]+|["'“”]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 400);

      if (!cleanedCaption) {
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
        caption: cleanedCaption,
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

  const httpServer = http.createServer(app);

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
