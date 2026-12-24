/** What a stream gives, until it ends or the loop is left, which cancels it. */
export async function* each<T>(stream: ReadableStream<T>): AsyncGenerator<T> {
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    await reader
      .cancel()
      .catch(() => {
        /* It has failed, which `read` said. */
      });
  }
}
