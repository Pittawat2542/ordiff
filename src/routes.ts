export async function loadRoute(pathname: string) {
  if (/^\/tools\/text-diff\/?$/.test(pathname))
    return (await import("./tools/text-diff")).default;
  return (await import("./App")).App;
}
