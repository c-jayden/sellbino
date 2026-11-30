import crypto from 'node:crypto';

/**
 * 服务端静态凭证加密工具（AES-256-GCM，完全兼容 Cloudflare Workers + Node.js）
 * - 使用环境变量 SELLBINO_ENCRYPTION_KEY（任意长度字符串，经 SHA-256 派生 32 字节密钥）
 * - 生产部署必须在 Cloudflare Workers Secrets 中配置 SELLBINO_ENCRYPTION_KEY
 * - 密文格式：enc:v1:<iv_b64>:<authTag_b64>:<cipher_b64>
 * - 向后兼容：读取到未加密的旧明文记录时自动原样返回，下次写入时自动升级为密文
 */

const ENC_PREFIX = 'enc:v1:';

function getMasterKey(): Buffer {
  const envSecret = process.env.SELLBINO_ENCRYPTION_KEY?.trim();
  if (envSecret) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  // 仅本地未配置时的固定开发回退密钥（生产环境务必配置 SELLBINO_ENCRYPTION_KEY Secret）
  return crypto.createHash('sha256').update('sellbino-local-dev-fallback-key-change-me').digest();
}

/** 使用 AES-256-GCM 加密敏感凭证；已是密文前缀时幂等原样返回，避免二次加密 */
export function encryptSecret(plain: string | null | undefined): string {
  const val = (plain ?? '').trim();
  if (!val) return '';
  if (val.startsWith(ENC_PREFIX)) return val;

  const key = getMasterKey();
  // AES-GCM 规范推荐 96-bit（12 字节）随机 IV，确保同明文每次落盘密文不同
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(val, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/** 解密 AES-256-GCM 密文；兼容历史未加密明文，AuthTag 校验失败或密文损坏时返回空串 */
export function decryptSecret(stored: string | null | undefined): string {
  const val = (stored ?? '').trim();
  if (!val) return '';
  if (!val.startsWith(ENC_PREFIX)) return val;

  try {
    const parts = val.slice(ENC_PREFIX.length).split(':');
    if (parts.length !== 3) return '';
    const [ivB64, tagB64, cipherB64] = parts;
    const key = getMasterKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(cipherB64, 'base64')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}
