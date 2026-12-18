// Puts the built script and stylesheet into ../VisualiserApp.html, which Visualiser.html pastes in (include_).
import { readFileSync, writeFileSync } from 'node:fs'

const css = readFileSync('dist/app.css', 'utf8')
const js = readFileSync('dist/app.js', 'utf8').replace(/<\/script/gi, '<\\/script')
const out = `<!-- Built from visualiser/ (npm run build). Do not edit by hand. -->\n<style>\n${css}\n</style>\n<script>\n${js}\n</script>\n`
writeFileSync('../VisualiserApp.html', out)
console.log('VisualiserApp.html: ' + Math.round(out.length / 1024) + ' KB')
