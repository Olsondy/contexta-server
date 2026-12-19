/** Browser-only previews. The server independently validates and publishes the original file. */
export async function prepareBadgeImagePreview(file: File) {
  if (file.size > 5 * 1024 * 1024) throw new Error('图片超过 5 MB，请压缩后重新选择。')
  const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer())
  if (![137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => signature[i] === value)) {
    throw new Error('请选择 PNG 格式的图片。')
  }
  const source = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('无法读取图片，请重新选择。'))
    reader.readAsDataURL(file)
  })
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('无法打开这张图片，请选择完整的 PNG 文件。'))
    image.src = source
  })
  if (
    image.naturalWidth !== image.naturalHeight ||
    image.naturalWidth < 512 ||
    image.naturalWidth > 4096
  ) {
    throw new Error('请使用边长 512–4096 px 的正方形图片。')
  }
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 512
  const context = canvas.getContext('2d')
  if (!context) throw new Error('当前浏览器无法处理图片，请更换浏览器重试。')
  context.drawImage(image, 0, 0, 512, 512)
  const color = canvas.toDataURL('image/png')
  const pixels = context.getImageData(0, 0, 512, 512)
  for (let i = 0; i < pixels.data.length; i += 4) {
    const gray = Math.round(
      (pixels.data[i] ?? 0) * 0.2126 +
        (pixels.data[i + 1] ?? 0) * 0.7152 +
        (pixels.data[i + 2] ?? 0) * 0.0722,
    )
    pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = gray
  }
  context.putImageData(pixels, 0, 0)
  return { color, grayscale: canvas.toDataURL('image/png') }
}
