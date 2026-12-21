import crypto from "crypto";

const ALGORITHM = "aes-256-gcm";

const getEncryptionKey = () => {
  const key = process.env.COOKIE_ENCRYPTION_KEY;
  if (!key) throw new Error("COOKIE_ENCRYPTION_KEY is not set");
  return Buffer.from(key, "base64");
};

export function encrypt(text: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(16); // fresh random IV for every cookie
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  let encrypted = cipher.update(text, "utf8", "hex");
  encrypted += cipher.final("hex");

  const authTag = cipher.getAuthTag().toString("hex");

  // Store the three parts needed to decrypt: IV, ciphertext and auth tag
  return `${iv.toString("hex")}:${encrypted}:${authTag}`;
}

export function decrypt(encryptedData: string): string | null {
  try {
    const key = getEncryptionKey();
    const parts = encryptedData.split(":");
    
    if (parts.length !== 3) return null;

    const iv = Buffer.from(parts[0], "hex");
    const encryptedText = parts[1];
    const authTag = Buffer.from(parts[2], "hex");

    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(encryptedText, "hex", "utf8");
    decrypted += decipher.final("utf8");

    return decrypted;
  } catch {
    // Tampered cookie or wrong key: the GCM auth tag check fails
    console.warn("Invalid session cookie: decryption failed.");
    return null;
  }
}