export async function galleryRequest(path, method = 'GET', data) {
  const options = { method, cache: 'no-store' };
  if (data !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(data);
  }
  const response = await fetch('/api/gallery/' + path, options);
  if (!response.headers.get('content-type')?.includes('application/json'))
    throw Error('Open the gallery using start-gallery.bat.');
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Gallery request failed.');
  return result;
}
