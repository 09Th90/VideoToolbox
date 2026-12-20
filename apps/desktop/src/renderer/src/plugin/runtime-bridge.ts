/**
 * 插件运行时桥：把宿主同一份 React / ReactDOM 命名空间挂到 globalThis。
 *
 * 插件构建工具把 react* 映射为读取 __VT_PLUGIN_RUNTIME__ 的虚拟 shim，
 * 这样插件 UI 不打包第二份 React（避免 hooks 失效），产物里也不残留裸模块名。
 * 必须在任何插件 UI 动态 import 之前执行（main.tsx 首行导入）。
 */
import * as React from 'react'
import * as ReactDOM from 'react-dom'
import * as ReactDOMClient from 'react-dom/client'
import * as JsxRuntime from 'react/jsx-runtime'
import * as JsxDevRuntime from 'react/jsx-dev-runtime'

export interface PluginRuntimeNamespace {
  react: typeof React
  'react-dom': typeof ReactDOM
  'react-dom/client': typeof ReactDOMClient
  'react/jsx-runtime': typeof JsxRuntime
  'react/jsx-dev-runtime': typeof JsxDevRuntime
}

declare global {
  // eslint-disable-next-line no-var
  var __VT_PLUGIN_RUNTIME__: PluginRuntimeNamespace | undefined
}

const runtime: PluginRuntimeNamespace = {
  react: React,
  'react-dom': ReactDOM,
  'react-dom/client': ReactDOMClient,
  'react/jsx-runtime': JsxRuntime,
  'react/jsx-dev-runtime': JsxDevRuntime
}

Object.defineProperty(globalThis, '__VT_PLUGIN_RUNTIME__', {
  value: Object.freeze(runtime),
  configurable: true,
  writable: true
})

export function getPluginRuntime(): PluginRuntimeNamespace {
  return globalThis.__VT_PLUGIN_RUNTIME__ ?? runtime
}