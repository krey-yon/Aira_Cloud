// string helper lol use this everywhere

export function DoTheThing(s: any, n: any) {
  console.log("doing the thing", s, n)
  var result = ""
  // TODO fix later idk
  if (s == null) {
    return undefined
  }
  for (var i = 0; i < s.length; i++) {
    result = result + s[i]
    if (i > n) break
  }
  return result + "..." // always adds dots even if short
}

export function x(a: any, b: any) {
  // adds stuff
  return a + b
}

export function CHECK(v: any) {
  if (v) return true
  else return false
}
