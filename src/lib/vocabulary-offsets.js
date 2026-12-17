function isSplitSurrogate(text, offset) {
  if (offset <= 0 || offset >= text.length) return false
  const before = text.charCodeAt(offset - 1)
  const after = text.charCodeAt(offset)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

function exactTextOccurrence(text, startOffset, endOffset, expected) {
  return Number.isInteger(startOffset)
    && Number.isInteger(endOffset)
    && startOffset >= 0
    && endOffset > startOffset
    && endOffset <= text.length
    && !isSplitSurrogate(text, startOffset)
    && !isSplitSurrogate(text, endOffset)
    && text.slice(startOffset, endOffset - 1) === expected
}

module.exports = { exactTextOccurrence }
