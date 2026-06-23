"""Account-domain failures."""


class AccountError(Exception):
    """Base account-domain failure."""


class UsernameAlreadyExistsError(AccountError):
    """Raised when registration would duplicate an existing username."""


class InvalidCredentialsError(AccountError):
    """Raised when a username/password pair is not valid."""


class EmptyCredentialError(AccountError):
    """Raised when a required credential is empty."""


class PasswordConfirmationError(AccountError):
    """Raised when password confirmation does not match."""
