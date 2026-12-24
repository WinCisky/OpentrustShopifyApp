import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { Readable } from "node:stream";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

/**
 * Backups: this key can only add new ones. Archive: it can also read the files back, and save one again if the first
 * attempt stopped halfway: S3 keeps what was there before. It cannot delete anything.
 */
const client = () =>
  new S3Client({
    region: process.env.AWS_REGION,
    credentials: {
      accessKeyId: process.env.BACKUP_AWS_ACCESS_KEY_ID!,
      secretAccessKey: process.env.BACKUP_AWS_SECRET_ACCESS_KEY!,
    },
  });
const limit = () => ({ abortSignal: AbortSignal.timeout(5 * 60_000) });

/** Returns the size. It fails if a backup with the same name is already there. */
export async function addBackup(file: string, path: string) {
  const { size } = await stat(path);
  await client().send(
    new PutObjectCommand({ Bucket: process.env.BACKUP_BUCKET, Key: file, Body: createReadStream(path), ContentLength: size, IfNoneMatch: "*" }),
    limit(),
  );
  return size;
}

/** Returns the size, after reading the file back and checking that it is the same. */
export async function writeArchive(file: string, path: string) {
  const { size } = await stat(path);
  await client().send(
    new PutObjectCommand({
      Bucket: process.env.ARCHIVE_BUCKET,
      Key: file,
      Body: createReadStream(path),
      ContentLength: size,
      // Of the Glacier classes, the one whose files can be read at once.
      StorageClass: "GLACIER_IR",
    }),
    limit(),
  );
  const { Body } = await client().send(new GetObjectCommand({ Bucket: process.env.ARCHIVE_BUCKET, Key: file }), limit());
  const [saved, local] = await Promise.all([sha256(Body as Readable), sha256(createReadStream(path))]);
  if (saved !== local) throw new Error(`${file} was not saved correctly`);
  return size;
}

async function sha256(content: AsyncIterable<Uint8Array>) {
  const hash = createHash("sha256");
  for await (const chunk of content) hash.update(chunk);
  return hash.digest("hex");
}
