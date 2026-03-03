/*
 * Copyright 2017 SideeX committers
 *
 *  Licensed under the Apache License, Version 2.0 (the "License");
 *  you may not use this file except in compliance with the License.
 *  You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 *  Unless required by applicable law or agreed to in writing, software
 *  distributed under the License is distributed on an "AS IS" BASIS,
 *  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *  See the License for the specific language governing permissions and
 *  limitations under the License.
 *
 */

import browser from 'webextension-polyfill'
import { isStaging } from '../common/utils'

let ideWindowId = undefined
let master = {}
let clickEnabled = true
let openedWindowIds = []

async function loadState() {
  try {
    const result = await browser.storage.local.get([
      'ideWindowId',
      'master',
      'clickEnabled',
      'openedWindowIds',
    ])
    ideWindowId = result.ideWindowId
    master = result.master || {}
    clickEnabled = result.clickEnabled !== false
    openedWindowIds = result.openedWindowIds || []
  } catch (e) {
    console.error('Failed to load state:', e)
  }
}

loadState().then(() => {
  if (isStaging) openPanel({ windowId: 0 })
})

function openPanel(tab) {
  let contentWindowId = tab.windowId
  if (ideWindowId) {
    browser.windows
      .update(ideWindowId, {
        focused: true,
      })
      .catch(function() {
        ideWindowId = undefined
        browser.storage.local.set({ ideWindowId: undefined })
        openPanel(tab)
      })
    return
  } else if (!clickEnabled) {
    return
  }

  clickEnabled = false
  browser.storage.local.set({ clickEnabled: false })
  setTimeout(function() {
    clickEnabled = true
    browser.storage.local.set({ clickEnabled: true })
  }, 1500)

  return openWindowFromStorageResolution()
    .then(function waitForPanelLoaded(panelWindowInfo) {
      return new Promise(function(resolve, reject) {
        let count = 0
        let interval = setInterval(function() {
          if (count > 100) {
            reject('SideeX editor has no response')
            clearInterval(interval)
          }

          browser.tabs
            .query({
              active: true,
              windowId: panelWindowInfo.id,
              status: 'complete',
            })
            .then(function(tabs) {
              if (tabs.length != 1) {
                count++
                return
              } else {
                master[contentWindowId] = panelWindowInfo.id
                browser.storage.local.set({ master })
                resolve(panelWindowInfo)
                clearInterval(interval)
              }
            })
        }, 200)
      })
    })
    .then(function bridge(panelWindowInfo) {
      ideWindowId = panelWindowInfo.id
      browser.storage.local.set({ ideWindowId })
      return browser.tabs.sendMessage(panelWindowInfo.tabs[0].id, {
        selfWindowId: panelWindowInfo.id,
        commWindowId: contentWindowId,
      })
    })
    .catch(function(e) {
      console.log(e) // eslint-disable-line no-console
    })
}

function openWindowFromStorageResolution() {
  let opts = {
    height: 690,
    width: 550,
  }
  return browser.storage.local
    .get()
    .then(storage => {
      if (sizeIsValid(storage.size)) {
        opts.height = storage.size.height
        opts.width = storage.size.width
      }
      if (originIsValid(storage.origin)) {
        opts.top = storage.origin.top
        opts.left = storage.origin.left
      }
      return browser.windows.create(
        Object.assign(
          {
            url: browser.runtime.getURL('index.html'),
            // url: browser.extension.getURL('index.html'),
            type: 'popup',
          },
          opts
        )
      )
    })
    .catch(e => {
      console.error(e) // eslint-disable-line no-console
      return browser.windows.create(
        Object.assign(
          {
            url: browser.runtime.getURL('index.html'),
            // url: browser.extension.getURL('index.html'),
            type: 'popup',
          },
          opts
        )
      )
    })
}

function sizeIsValid(size) {
  return size && sideIsValid(size.height) && sideIsValid(size.width)
}

function sideIsValid(number) {
  return number && number.constructor.name === 'Number' && number > 50
}

function originIsValid(origin) {
  return origin && pointIsValid(origin.top) && pointIsValid(origin.left)
}

function pointIsValid(point) {
  return point >= 0 && point.constructor.name === 'Number'
}

// browser.browserAction.onClicked.addListener(openPanel)
browser.action.onClicked.addListener(openPanel)

browser.windows.onRemoved.addListener(function(windowId) {
  let keys = Object.keys(master)
  for (let key of keys) {
    if (master[key] === windowId) {
      delete master[key]
      if (keys.length === 1) {
        browser.contextMenus.removeAll()
      }
    }
  }
  browser.storage.local.set({ master })
  if (windowId === ideWindowId) {
    ideWindowId = undefined
    browser.storage.local.set({ ideWindowId })
    Promise.all(
      openedWindowIds.map(windowId =>
        browser.windows.remove(windowId).catch(() => {
          /* Window was removed previously by the user */
        })
      )
    ).then(() => {
      openedWindowIds = []
      browser.storage.local.set({ openedWindowIds })
    })
  }
})

let port

browser.contextMenus.onClicked.addListener(function(info) {
  port.postMessage({ cmd: info.menuItemId })
})

browser.runtime.onConnect.addListener(function(m) {
  port = m
})

browser.runtime.onMessage.addListener(handleInternalMessage)

function handleInternalMessage(message) {
  if (message.restart && message.controller && message.controller.id) {
    ideWindowId = undefined
    browser.storage.local.set({ ideWindowId: undefined })

    browser.runtime
      .sendMessage({
        uri: '/private/close',
        verb: 'post',
        payload: null,
      })
      .then(() => {
        openPanel({ windowId: 0 }).then(() => {
          var payload = { ...message }
          delete payload.restart

          const newMessage = {
            uri: '/private/connect',
            verb: 'post',
            payload: payload,
          }
          browser.runtime
            .sendMessage(newMessage)
            .then(
              browser.runtime.sendMessage(message.controller.id, {
                connected: true,
              })
            )
            .catch(() => {
              browser.runtime.sendMessage(
                message.controller.id,
                'Error Connecting to Selenium IDE'
              )
            })
        })
      })
  }
}

browser.runtime.onMessageExternal.addListener(
  (message, sender, sendResponse) => {
    if (!message.payload) {
      message.payload = {}
    }

    let payload = message.payload

    payload.sender = sender.id
    if (message.uri.startsWith('/private/')) {
      return sendResponse(false)
    }
    browser.runtime
      .sendMessage(message)
      .then(sendResponse)
      .catch(() => {
        if (message.uri == '/control' && message.verb == 'post') {
          return openPanel({ windowId: 0 }).then(() => {
            const newMessage = {
              uri: '/private/connect',
              verb: 'post',
              payload: {
                controller: {
                  id: payload.sender,
                  name: payload.name,
                  version: payload.version,
                  commands: payload.commands,
                  dependencies: payload.dependencies,
                  jest: payload.jest,
                  exports: payload.exports,
                },
              },
            }
            browser.runtime.sendMessage(newMessage).then(sendResponse)
          })
        } else if (message.openSeleniumIDEIfClosed) {
          return openPanel({ windowId: 0 }).then(() => {
            sendResponse(true)
          })
        } else {
          return sendResponse({ error: 'Selenium IDE is not active' })
        }
      })
    return true
  }
)

browser.runtime.onInstalled.addListener(() => {
  // Notify updates only in production
  if (process.env.NODE_ENV === 'production') {
    browser.storage.local.set({
      updated: true,
    })
  }
})

// Inject scripts using chrome.scripting.executeScript for MV3 CSP compliance
// Inject scripts using chrome.scripting.executeScript for MV3 CSP compliance
const scriptsToInject = [
  'assets/vendor/global.js',
  'assets/vendor/selenium-browserdetect.js',
  'assets/atoms.js',
  'assets/polyfills.js',
  'assets/escape.js',
  'assets/playback.js',
  'assets/record.js',
]

async function injectScripts(tabId) {
  for (const script of scriptsToInject) {
    try {
      await browser.scripting.executeScript({
        target: { tabId: tabId, allFrames: true },
        files: [script],
      })
    } catch (e) {
      console.error('Failed to inject', script, e)
    }
  }
}

// browser.action.onClicked.addListener(tab => {
//   console.log('tab id', tab.id)
//   if (!tab.url.startsWith('chrome://')) {
//     injectScripts(tab.id)
//   }
// })

browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (
    changeInfo.status === 'complete' &&
    tab.url &&
    !tab.url.startsWith('chrome')
  ) {
    // injectScripts(tabId)
  }
})
