import { describe, expect, test } from 'bun:test'
import { assertSafeSvg, generateImage } from '../pictures.ts'

const svg = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">${inner}</svg>`

describe('assertSafeSvg', () => {
  test('allows self-contained drawings, including internal references', () => {
    expect(() => assertSafeSvg(svg('<rect width="10" height="10" fill="red"/>'))).not.toThrow()
    expect(() => assertSafeSvg(svg('<defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use href="#g"/>'))).not.toThrow()
  })
  test('rejects non-SVG input', () => {
    expect(() => assertSafeSvg('<html></html>')).toThrow(/not an SVG/)
  })
  test.each([
    ['external image', '<image href="file:///Users/x/secret.png"/>', /outside files/],
    ['xlink to the web', '<image xlink:href="https://evil.example/x.png"/>', /outside files/],
    ['css url()', '<rect style="fill:url(https://evil.example/a)"/>', /url\(\)/],
    ['script', '<script>alert(1)</script>', /scripts/],
    ['event handler', '<rect onload="x()"/>', /scripts/],
    ['foreignObject', '<foreignObject><iframe/></foreignObject>', /scripts/],
    ['javascript: link', '<a href="javascript:x()">x</a>', /outside files|scripts/],
    ['css import', '<style>@import "x.css";</style>', /scripts/],
  ])('rejects %s', (_, inner, err) => {
    expect(() => assertSafeSvg(svg(inner))).toThrow(err)
  })
  test('rejects entity tricks', () => {
    expect(() => assertSafeSvg('<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>' + svg('&x;'))).toThrow()
  })
})

describe('generateImage', () => {
  test('explains clearly when the model is not installed', async () => {
    process.env.HAL_CHAT_DIR = `${process.env.HAL_CHATS_DIR}/test-chat`
    await expect(generateImage('a raccoon')).rejects.toThrow(/not installed/)
    await expect(generateImage('   ')).rejects.toThrow(/prompt is required/)
  })
})
