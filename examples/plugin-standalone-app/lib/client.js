import React from 'react'
import { useStandaloneApp } from '@timon/ui'

/**
 * A page plugin that can also live in a window of its own. The page is the
 * same in both places: the `standalone` block of the manifest only tells
 * the product which page to open, under which name and icon. Draw it so it
 * holds at the `minSize` the manifest declares.
 *
 * `useStandaloneApp()` is `null` in Timon's layout and the app's window
 * otherwise: the title after the app's name, the badge on its icon, a
 * notification, each within what `standalone.permissions` declares.
 * @param {import('@timon-ai/sdk').ClientContext} ctx
 */
export function apply(ctx) {
  function ExampleApp() {
    const app = useStandaloneApp()
    const [count, setCount] = React.useState(0)
    React.useEffect(() => { app?.setTitle(count ? `${count} new` : null) }, [app, count])
    React.useEffect(() => { void app?.setBadge(count) }, [app, count])
    return React.createElement(
      'main',
      { style: { padding: 24 } },
      React.createElement('h1', null, 'Example app'),
      React.createElement('p', null, app
        ? `Running as ${app.name}, in a window of its own.`
        : 'Install me as an app to open me in a window of my own.'),
      app && React.createElement('button', {
        type: 'button',
        onClick: () => {
          setCount((n) => n + 1)
          void app.notify({ title: 'Example app', body: 'Something new arrived.' })
        },
      }, 'Add one'),
    )
  }

  return ctx.slots.register({ slot: 'page', key: '/example-app' }, ExampleApp)
}
