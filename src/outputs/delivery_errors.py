# The delivery error messages the server can store (safe_error), as catalogue
# keys: {n} stands for a value inserted into the message. The WebUI gets them
# in the delivery history filter options and searches a stored message by its
# translation; the server takes
# only these as search templates. tests/test_delivery_error_templates.py fails
# when a message an adapter stores, also an exception's message, is missing.
# No docstrings here: tools/i18n_extract.mjs catalogues every literal of this
# file.

# The message of outputs.teams.TeamsModernImageUnavailable, stored as
# str(error) (outputs/platform.py).
TEAMS_MODERN_IMAGE_UNAVAILABLE = (
    "Microsoft Teams Modern Card requires the shared rendered "
    "image to be published from a credential-free HTTPS origin. "
    "Configure NOWLERT_TEAMS_PUBLIC_BASE_URL or webui.public_url "
    "and ensure the state directory is writable."
)

# The message of a delivery whose host name could not be resolved
# (outputs/platform_common.host_not_found_result).
DESTINATION_HOST_NOT_FOUND_MESSAGE = (
    "The destination host could not be found. Check its address."
)

DELIVERY_ERROR_TEMPLATES = (
    "Accepted by Nowlert Mobile; device delivery, read and acknowledgement are separate.",
    "Check the Mobile URL, topic ID and publish key.",
    "Discord accepted the message but did not retain the packaged image attachment.",
    "Discord accepted the message but did not retain the rendered image attachment.",
    "Microsoft Teams payload is {0} bytes and exceeds the {1}-byte limit.",
    "Mobile did not return the expected HTTP 202 acceptance.",
    "SMTP TLS negotiation or certificate validation failed.",
    "SMTP accepted only some recipients. Nowlert will not retry automatically to avoid duplicate email.",
    "SMTP authentication failed.",
    "SMTP authentication is configured but the password is missing.",
    "Signing is on, but no signing key is stored; nothing was sent. Add a signing key or switch signing off, then save.",
    "Slack Modern Card requires the shared rendered image to be published from the public Nowlert media endpoint.",
    "The Email destination configuration is invalid.",
    "The Email destination could not complete delivery.",
    "The SMTP server could not be reached or disconnected.",
    "The SMTP server does not support the configured TLS mode.",
    "The SMTP server rejected every recipient.",
    "The SMTP server rejected the delivery.",
    "The SMTP server rejected the message.",
    "The SMTP server returned a temporary failure.",
    "The SMTP server temporarily rejected every recipient.",
    "The destination redirected the delivery to an address that is not allowed; the redirect was not followed.",
    "The destination resolved to an address that is not allowed when Nowlert connected; nothing was sent.",
    "The packaged Discord notification icon could not be opened.",
    "The packaged Discord notification icon is unavailable.",
    "The webhook body is larger than 64 KiB; nothing was sent.",
    "The webhook credential's headers are not allowed; nothing was sent.",
    "The webhook's method, headers or template are not allowed; nothing was sent. Review and save the destination.",
    "destination returned HTTP {0}",
    TEAMS_MODERN_IMAGE_UNAVAILABLE,
    DESTINATION_HOST_NOT_FOUND_MESSAGE,
)
