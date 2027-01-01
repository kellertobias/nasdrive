// Some SMB files are owned by another UID. Only this small helper gets
// CAP_LEASE, never the web server. No path, input bytes or commands are read.
// The parent keeps the same open file description after this process exits.
#define _GNU_SOURCE
#include <fcntl.h>
#include <signal.h>
#include <unistd.h>

int main(void) {
    if (signal(SIGIO, SIG_IGN) == SIG_ERR ||
        fcntl(STDIN_FILENO, F_SETLEASE, F_RDLCK) < 0)
        return 1;
    return fcntl(STDIN_FILENO, F_SETOWN, 0) < 0;
}
