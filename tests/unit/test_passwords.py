from backend.infrastructure.security.passwords import PasswordHasher


def test_password_hasher_accepts_single_character_password() -> None:
    hasher = PasswordHasher()
    encoded = hasher.hash("x")

    assert hasher.verify("x", encoded)
    assert not hasher.verify("y", encoded)


def test_password_hasher_uses_unique_salts() -> None:
    hasher = PasswordHasher()

    assert hasher.hash("same") != hasher.hash("same")
