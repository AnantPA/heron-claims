import { Readable } from 'node:stream';
import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getConfig } from '../config.js';

let client: S3Client | undefined;

/**
 * S3 client. Locally S3_ENDPOINT points at MinIO (path-style); on AWS it is unset and the SDK's
 * default credential chain (IAM role) is used unless explicit keys are configured.
 */
export function getS3(): S3Client {
  if (!client) {
    const { s3 } = getConfig();
    client = new S3Client({
      region: s3.region,
      endpoint: s3.endpoint,
      forcePathStyle: Boolean(s3.endpoint),
      credentials:
        s3.accessKeyId && s3.secretAccessKey
          ? { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey }
          : undefined,
    });
  }
  return client;
}

const bucket = () => getConfig().s3.bucket;

export async function putObject(key: string, body: Buffer, contentType: string): Promise<void> {
  await getS3().send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: body, ContentType: contentType }));
}

export async function getObjectStream(key: string): Promise<{ stream: Readable; contentLength?: number }> {
  const res = await getS3().send(new GetObjectCommand({ Bucket: bucket(), Key: key }));
  if (!res.Body) throw new Error(`Object ${key} has no body`);
  return { stream: res.Body as Readable, contentLength: res.ContentLength };
}

export async function getObjectBuffer(key: string): Promise<Buffer> {
  const { stream } = await getObjectStream(key);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** Multipart upload of a stream of unknown length (used for large CSV exports). */
export async function uploadStream(key: string, body: Readable, contentType: string): Promise<void> {
  const upload = new Upload({
    client: getS3(),
    params: { Bucket: bucket(), Key: key, Body: body, ContentType: contentType },
    partSize: 8 * 1024 * 1024,
    queueSize: 2,
  });
  await upload.done();
}

export async function checkS3(): Promise<void> {
  await getS3().send(new HeadBucketCommand({ Bucket: bucket() }));
}

/** Creates the bucket if it does not exist (local development / first start). */
export async function ensureBucket(): Promise<void> {
  try {
    await checkS3();
  } catch {
    await getS3().send(new CreateBucketCommand({ Bucket: bucket() }));
  }
}
