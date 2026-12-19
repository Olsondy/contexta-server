export function publicTextChunks(text: string): string[] {
  const characters = Array.from(text)
  const chunks: string[] = []
  for (let index = 0; index < characters.length; index += 16) {
    chunks.push(characters.slice(index, index + 16).join(''))
  }
  return chunks.length > 0 ? chunks : [text]
}
