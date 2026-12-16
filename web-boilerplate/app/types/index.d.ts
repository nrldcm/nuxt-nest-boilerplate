declare module '#app' {
  interface PageMeta {
    public?: boolean
    permission?: string | string[]
    title?: string
  }
}

declare module 'vue-router' {
  interface RouteMeta {
    public?: boolean
    permission?: string | string[]
    title?: string
  }
}

export {}
