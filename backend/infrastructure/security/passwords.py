"""Password hashing without product-level strength restrictions."""

from __future__ import annotations

import base64
import hashlib
import hmac
import os


class PasswordHasher:
    """Hash and verify non-empty passwords with scrypt.

    Product policy intentionally imposes no minimum length or composition rule.
    Storage remains one-way and salted.
    """

    algorithm = "scrypt"
    n = 2**14
    r = 8
    p = 1
    dklen = 64

    def hash(self, password: str) -> str:
        if password == "":
            raise ValueError("Password must not be empty")
        salt = os.urandom(16)
        digest = hashlib.scrypt(
            password.encode("utf-8"), salt=salt, n=self.n, r=self.r, p=self.p, dklen=self.dklen
        )
        return "$".join(
            (
                self.algorithm,
                str(self.n),
                str(self.r),
                str(self.p),
                base64.urlsafe_b64encode(salt).decode("ascii"),
                base64.urlsafe_b64encode(digest).decode("ascii"),
            )
        )

    def verify(self, password: str, encoded: str) -> bool:
        try:
            algorithm, n, r, p, salt_text, digest_text = encoded.split("$", 5)
            if algorithm != self.algorithm:
                return False
            salt = base64.urlsafe_b64decode(salt_text.encode("ascii"))
            expected = base64.urlsafe_b64decode(digest_text.encode("ascii"))
            candidate = hashlib.scrypt(
                password.encode("utf-8"),
                salt=salt,
                n=int(n),
                r=int(r),
                p=int(p),
                dklen=len(expected),
            )
        except (ValueError, TypeError):
            return False
        return hmac.compare_digest(candidate, expected)
