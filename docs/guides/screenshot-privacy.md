# Screenshot privacy

The screenshots and other images under `docs/images/` illustrate the
documentation. This page states what they may show and how to report one that
shows something it should not.

## Policy

- Screenshots of Nowlert are taken on a development installation with sample
  accounts and sample data. Screenshots of other products (for example a
  monitoring console or a chat client) come from a lab installation. None comes
  from a customer installation.
- Account names, destination names, filter names and channel labels in the
  screenshots are neutral sample data and are shown unmasked.
- Private values are masked before an image is published: URLs and host names,
  tokens and keys, IP and e-mail addresses, credentials, personal names,
  profile pictures and device names.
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
