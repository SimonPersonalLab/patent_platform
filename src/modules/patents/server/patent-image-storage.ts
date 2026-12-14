import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";

let client: S3Client | undefined;

export async function readPatentImage(key: string, abortSignal?: AbortSignal) {
  const endpoint = process.env.MINIO_ENDPOINT;
  const accessKeyId = process.env.MINIO_ACCESS_KEY;
  const secretAccessKey = process.env.MINIO_SECRET_KEY;
  const bucket = process.env.MINIO_BUCKET_NAME;
  if (!endpoint || !accessKeyId || !secretAccessKey || !bucket) {
    throw new Error("专利附图 MinIO 配置不完整");
  }
  client ??= new S3Client({
    endpoint,
    region: process.env.MINIO_REGION || "us-east-1",
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  });
  return client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), {
    abortSignal,
  });
}
