
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: MascotPart

> **MascotPart** = \{ `head?`: `never`; `label`: [`MascotPartLabel`](MascotPartLabel.md); `skull`: \{ `bottom`: `number`; `height`: `number`; `radius`: `number`; `top`: `number`; \}; `type`: `"shape"`; \} \| \{ `head`: [`MascotHeadComponent`](MascotHeadComponent.md); `label`: [`MascotPartLabel`](MascotPartLabel.md); `skull?`: `never`; `type`: `"shape"`; \} \| \{ `hex`: `string`; `label`: [`MascotPartLabel`](MascotPartLabel.md); `type`: `"color"`; \} \| \{ `blink?`: `boolean`; `label`: [`MascotPartLabel`](MascotPartLabel.md); `left`: readonly [`MascotPoint`](MascotPoint.md)[]; `middle?`: readonly [`MascotPoint`](MascotPoint.md)[]; `right?`: readonly [`MascotPoint`](MascotPoint.md)[]; `type`: `"eyes"`; \} \| \{ `label`: [`MascotPartLabel`](MascotPartLabel.md); `svg`: `string`; `tilt?`: `number`; `type`: `"acc"`; \}

## Union Members

### Type Literal

\{ `head?`: `never`; `label`: [`MascotPartLabel`](MascotPartLabel.md); `skull`: \{ `bottom`: `number`; `height`: `number`; `radius`: `number`; `top`: `number`; \}; `type`: `"shape"`; \}

#### head?

> `optional` **head?**: `never`

#### label

> **label**: [`MascotPartLabel`](MascotPartLabel.md)

#### skull

> **skull**: `object`

Top width (56–96), bottom width (56–96), height (48–84) and corner
radius (4–40) of the skull, in the 100×100 box whose head sits on
y = 92. Numbers, not an outline: ears, mask, screen and accessory are
placed from them.

##### skull.bottom

> **bottom**: `number`

##### skull.height

> **height**: `number`

##### skull.radius

> **radius**: `number`

##### skull.top

> **top**: `number`

#### type

> **type**: `"shape"`

***

### Type Literal

\{ `head`: [`MascotHeadComponent`](MascotHeadComponent.md); `label`: [`MascotPartLabel`](MascotPartLabel.md); `skull?`: `never`; `type`: `"shape"`; \}

#### head

> **head**: [`MascotHeadComponent`](MascotHeadComponent.md)

The whole head of an agent wearing this shape, drawn by the pack
instead of Timon, whatever the 2D / 3D mascot style. A head that throws
is replaced by Timon's default head for that agent.

#### label

> **label**: [`MascotPartLabel`](MascotPartLabel.md)

#### skull?

> `optional` **skull?**: `never`

#### type

> **type**: `"shape"`

***

### Type Literal

\{ `hex`: `string`; `label`: [`MascotPartLabel`](MascotPartLabel.md); `type`: `"color"`; \}

#### hex

> **hex**: `string`

`#rrggbb`; blended into fur like every dyed colour, so the head stays a plush.

#### label

> **label**: [`MascotPartLabel`](MascotPartLabel.md)

#### type

> **type**: `"color"`

***

### Type Literal

\{ `blink?`: `boolean`; `label`: [`MascotPartLabel`](MascotPartLabel.md); `left`: readonly [`MascotPoint`](MascotPoint.md)[]; `middle?`: readonly [`MascotPoint`](MascotPoint.md)[]; `right?`: readonly [`MascotPoint`](MascotPoint.md)[]; `type`: `"eyes"`; \}

#### blink?

> `optional` **blink?**: `boolean`

`false`: drawn or closed eyes, which never blink. Default `true`.

#### label

> **label**: [`MascotPartLabel`](MascotPartLabel.md)

#### left

> **left**: readonly [`MascotPoint`](MascotPoint.md)[]

The left eye, a closed outline of 3 to 128 points centred on (0, 0).

#### middle?

> `optional` **middle?**: readonly [`MascotPoint`](MascotPoint.md)[]

A glyph between the eyes; absent: none.

#### right?

> `optional` **right?**: readonly [`MascotPoint`](MascotPoint.md)[]

The right eye; absent: the left one mirrored.

#### type

> **type**: `"eyes"`

***

### Type Literal

\{ `label`: [`MascotPartLabel`](MascotPartLabel.md); `svg`: `string`; `tilt?`: `number`; `type`: `"acc"`; \}

#### label

> **label**: [`MascotPartLabel`](MascotPartLabel.md)

#### svg

> **svg**: `string`

SVG shapes drawn around (0, 0) in a box of about 32 × 32, without an
`<svg>` root, up to 16 KiB and 200 elements. Only `g`, `path`, `rect`,
`circle`, `ellipse`, `line`, `polyline` and `polygon`, with geometry and
presentation attributes (`fill`, `stroke`, `opacity`, `transform`…). No
text, `style`, `class`, `id`, link, `on*` handler or `url(…)`: such a
part is refused, never trimmed.

#### tilt?

> `optional` **tilt?**: `number`

Degrees the tool is tilted by in the paw, -90 to 90. Default 0.

#### type

> **type**: `"acc"`
