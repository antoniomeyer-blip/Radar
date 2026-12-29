"""Compatível com packages/shared/src/crypto.ts: versão(1) | iv(12) | tag(16) | ciphertext (AES-256-GCM)."""

import base64
import json
from typing import Any

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def load_key(b64: str) -> bytes:
    if not b64:
        raise ValueError("OE_CREDENTIALS_KEY ausente")
    key = base64.b64decode(b64)
    if len(key) != 32:
        raise ValueError("OE_CREDENTIALS_KEY precisa ter 32 bytes em base64")
    return key


def decrypt_json(blob: bytes, key: bytes) -> Any:
    if not blob or blob[0] != 1:
        raise ValueError("versão de credencial desconhecida")
    iv, tag, ct = blob[1:13], blob[13:29], blob[29:]
    return json.loads(AESGCM(key).decrypt(iv, ct + tag, None).decode("utf-8"))


def encrypt_json(value: Any, key: bytes, iv: bytes) -> bytes:
    """Só para testes (o app é quem grava credenciais)."""
    out = AESGCM(key).encrypt(iv, json.dumps(value).encode(), None)
    return bytes([1]) + iv + out[-16:] + out[:-16]
