// Only ASCII without control characters, quotes or escapes is eligible.
// Keep UTF-8 checks and JSON escape processing in Stag.
export function stringPool() {
  const values = new Map()
  let prefix
  function stash(s) {
    if (/["\\\x00-\x1f\x7f-\xff]/.test(s)) return s
    prefix ??= crypto.randomUUID()
    const key = prefix + '-' + values.size
    values.set(key,s)
    return key
  }
  return {
    stash,
    restore: key => values.get(key) ?? key,
    pack: raw => raw.replace(/((?:^|[:,\[])[ \r\n\t]*)"([^"\\\x00-\x1f\x7f-\xff]{4096,})"(?=[ \r\n\t]*(?:[,\]}]|$))/g,
      (_,before,s) => before + '"' + stash(s) + '"'),
    unpack: raw => !prefix ? raw : raw.replace(new RegExp('"(' + prefix + '-[0-9]+)"','g'),
      (_,key) => '"' + values.get(key) + '"')
  }
}
