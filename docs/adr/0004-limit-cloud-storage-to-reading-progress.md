# Limit cloud storage to reading progress

The project can use a hosted sync database on a free plan with billing disabled. The only reader content stored there is each comic's current reading position, with the minimum identifiers and ordering information needed to match and sync it. Comic files, images, titles, filenames, and the local library catalog stay on the reader's devices.

Protect access to that progress with the minimum necessary authentication records. The authentication and recovery flow, provider, and retention details remain open. If the service is unavailable or reaches its quota, the reader can keep reading and saving progress locally.
