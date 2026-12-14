
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: PluginAgentLookCustomColor

> **PluginAgentLookCustomColor** = `` `#${HexDigit}${string}${HexDigit}` ``

A fur off the palette, mixed with the colour picker: `#` then exactly six
hexadecimal digits (`^#[0-9a-fA-F]{6}$`), either case on write, read back
lower-case. TypeScript cannot count the digits (six positions would make a
union of over a hundred million members), so the type checks the `#` and the
first and last digits; any other length is refused by the daemon with
`invalid`.
