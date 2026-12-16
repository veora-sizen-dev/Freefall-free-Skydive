// The only door between a page and the main process. It carries requests and
// state; keys go in and never come back.
import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge } from '../shared/types'

const CHANNELS = ['state', 'talk', 'voice', 'say', 'draw', 'page']
const bridge: Bridge = {
  request: (r) => ipcRenderer.invoke('request', r),
  state: () => ipcRenderer.invoke('state'),
  on: (channel, fn) => {
    if (!CHANNELS.includes(channel)) throw new Error('unknown channel')
    const l = (_: unknown, v: unknown) => fn(v)
    ipcRenderer.on(channel, l)
    return () => ipcRenderer.off(channel, l)
  },
}
contextBridge.exposeInMainWorld('tiller', bridge)
