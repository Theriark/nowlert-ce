# Screenshot privacy

The screenshots and other images under `docs/images/` illustrate the
documentation. This page states what they may show and how to report one that
shows something it should not.

## Policy

- Screenshots of Nowlert use sample accounts and sample data; one capture is
  generated from sample data instead of a live session. Screenshots of other
  products (for example a monitoring console or a chat client) are taken on the
  project's own installations. None comes from a customer installation.
- Sample values are shown unmasked: account names, sample host names, record
  identifiers, and destination, filter and channel names.
- Real or private values are masked before an image is published: real URLs and
  private host names, tokens and keys, IP and e-mail addresses, credentials,
  personal names, profile pictures and device names.
- Every mask is a solid black box with hard edges that changes nothing else in
  the image. Blur, pixelation, grey or tinted boxes and partial masks are not
  used.
- Images carry no EXIF, XMP, author, artist, creator or copyright metadata.
- An image that cannot be masked without losing what it shows is removed.

The [image inventory](../images/INVENTORY.md) lists every published image.

## Reporting a leak

If you find a private value in an image or a text record under `docs/images/`,
open an issue at <https://github.com/Theriark/nowlert-ce/issues>. Name the
file and describe where in the image the value is, but do not attach the image,
a crop of it or the value itself. The project then masks or removes the image.
