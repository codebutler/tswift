/*
 * callback_release_queue.c — hand a destroyed closure context's callback id
 * from whatever thread destroyed it to the JavaScript thread.
 *
 * `BSCallbackContext.deinit` (bs_callback_context.swift) fires a C cleanup
 * hook with the context's id on the thread that dropped its last reference,
 * which may be a SwiftUI worker. Nothing on that thread may touch
 * JavaScriptCore, so this file only records the id. The JS side drains the
 * queue on its own thread and closes the `JSCallback` that id names.
 *
 * Why closing is safe once an id is queued: the context is the only way native
 * code reaches the callback (its word0 holds the callback's address), and
 * `deinit` runs only after the last reference — including any in-flight
 * invocation's — is gone. Nothing can call the callback after this point.
 *
 * Id 0 means "no releasable callback" and is never queued; contexts created
 * for other purposes use it.
 */

#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

static pthread_mutex_t queue_lock = PTHREAD_MUTEX_INITIALIZER;
static uint64_t *queue = NULL;
static size_t queue_len = 0;
static size_t queue_cap = 0;

/* The cleanup hook. Signature matches BSCallbackCleanup. */
void bs_callback_release_enqueue(uint64_t id) {
    if (id == 0) return;
    pthread_mutex_lock(&queue_lock);
    if (queue_len == queue_cap) {
        size_t cap = queue_cap == 0 ? 64 : queue_cap * 2;
        uint64_t *grown = realloc(queue, cap * sizeof(uint64_t));
        if (grown == NULL) {
            /* Out of memory: the id is lost and its callback stays open for
             * the life of the process — a leak, never a use-after-free. */
            pthread_mutex_unlock(&queue_lock);
            return;
        }
        queue = grown;
        queue_cap = cap;
    }
    queue[queue_len++] = id;
    pthread_mutex_unlock(&queue_lock);
}

/* Move up to `cap` queued ids into `out`; returns how many were moved. */
uint64_t bs_callback_release_drain(uint64_t *out, uint64_t cap) {
    pthread_mutex_lock(&queue_lock);
    size_t n = queue_len < cap ? queue_len : (size_t)cap;
    if (n > 0) {
        memcpy(out, queue, n * sizeof(uint64_t));
        memmove(queue, queue + n, (queue_len - n) * sizeof(uint64_t));
        queue_len -= n;
    }
    pthread_mutex_unlock(&queue_lock);
    return n;
}
