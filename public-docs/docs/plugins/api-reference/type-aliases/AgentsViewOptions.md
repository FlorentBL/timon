
<!-- Generated file. Do not edit by hand. Run npm run gen:sdk. -->

# Type Alias: AgentsViewOptions

> **AgentsViewOptions** = `object`

What a view of the Agents page says about itself to the page's view
selector (slots `agents.view` and `agents.canvas.style`, client API 23). All optional: a view that
declares none is listed under its registration key, with a neutral picto,
after the views that give a rank.

## Properties

### icon?

> `optional` **icon?**: `string`

SVG markup or the URL of an SVG, same rules as `WidgetOptions.icon`: painted as a mask, only its shape counts.

***

### label?

> `optional` **label?**: `string`

Name shown beside the picto, 40 characters at most; pass your own translated text.

***

### order?

> `optional` **order?**: `number`

Place in the selector, lower first. The product's views take 10 (Canvas) and 20 (Projects).
