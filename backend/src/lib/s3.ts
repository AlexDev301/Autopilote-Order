import { env } from '@/config/env';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

let client: S3Client | null = null;

export function isS3Configured() {
  return Boolean(env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY);
}

export function s3Bucket() {
  if (!env.S3_BUCKET) throw new Error('S3_BUCKET is not set');
  return env.S3_BUCKET;
}

function s3(): S3Client {
  if (!isS3Configured()) throw new Error('S3 is not configured');
  client ??= new S3Client({
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID!,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY!
    }
  });
  return client;
}

export async function putObject(params: {
  key: string;
  body: Buffer;
  contentType: string;
  metadata?: Record<string, string>;
}) {
  await s3().send(
    new PutObjectCommand({
      Bucket: s3Bucket(),
      Key: params.key,
      Body: params.body,
      ContentType: params.contentType,
      ContentLength: params.body.length,
      Metadata: params.metadata,
      ...(env.S3_SERVER_SIDE_ENCRYPTION && { ServerSideEncryption: 'AES256' })
    })
  );
}

export async function deleteObject(key: string) {
  await s3().send(new DeleteObjectCommand({ Bucket: s3Bucket(), Key: key }));
}

/**
 * Ссылка на скачивание. Публичный бакет/CDN (S3_PUBLIC_URL) - прямая ссылка,
 * иначе - подписанная ссылка на S3_PRESIGN_TTL_SEC.
 */
export async function getDownloadUrl(key: string, fileName?: string): Promise<string> {
  if (env.S3_PUBLIC_URL) {
    return `${env.S3_PUBLIC_URL.replace(/\/$/, '')}/${key.split('/').map(encodeURIComponent).join('/')}`;
  }
  return getSignedUrl(
    s3(),
    new GetObjectCommand({
      Bucket: s3Bucket(),
      Key: key,
      ...(fileName && {
        ResponseContentDisposition: `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`
      })
    }),
    { expiresIn: env.S3_PRESIGN_TTL_SEC }
  );
}

/** Проверка доступа к бакету (для /health и статуса) */
export async function checkS3(): Promise<{ ok: boolean; error?: string }> {
  if (!isS3Configured()) return { ok: false, error: 'not configured' };
  try {
    await s3().send(new HeadBucketCommand({ Bucket: s3Bucket() }));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.name || err.message : String(err) };
  }
}
