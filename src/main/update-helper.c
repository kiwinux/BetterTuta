#define _GNU_SOURCE
#define _DARWIN_C_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

static int exchange(const char *installed, const char *candidate) {
#ifdef __APPLE__
	return renamex_np(installed, candidate, RENAME_SWAP);
#else
	return renameat2(AT_FDCWD, installed, AT_FDCWD, candidate, RENAME_EXCHANGE);
#endif
}

static pid_t launch(char **args, const char *stage) {
	pid_t pid = fork();
	if (pid == 0) {
		if (stage) setenv("BETTERTUTA_UPDATE_STAGE", stage, 1);
		else {
			unsetenv("BETTERTUTA_UPDATE_STAGE");
			setenv("BETTERTUTA_UPDATE_FAILED", "1", 1);
		}
		execv(args[0], args);
		_exit(127);
	}
	return pid;
}

static int acknowledged(const char *path, const char *version) {
	FILE *file = fopen(path, "r");
	if (!file) return 0;
	char value[32] = {0};
	size_t count = fread(value, 1, sizeof(value) - 1, file);
	fclose(file);
	return count == strlen(version) && strcmp(value, version) == 0;
}

int main(int argc, char **argv) {
	if (argc < 8) return 1;
	pid_t parent = (pid_t)strtol(argv[1], NULL, 10);
	const char *directory = argv[2], *installed = argv[3], *version = argv[6];
	const char *base = strrchr(directory, '/'), *target = strrchr(installed, '/');
	const char prefix[] = ".bettertuta-update-";
	struct stat stage, original;
	if (parent <= 1 || directory[0] != '/' || installed[0] != '/' || !base || !target ||
		base - directory != target - installed || strncmp(directory, installed, (size_t)(base - directory)) != 0 ||
		strncmp(base + 1, prefix, sizeof(prefix) - 1) != 0 || strlen(base + 1) != sizeof(prefix) - 1 + 6 ||
		lstat(directory, &stage) != 0 || !S_ISDIR(stage.st_mode) || stage.st_uid != getuid() || (stage.st_mode & 077) != 0) return 1;

	char payload[PATH_MAX], ready[PATH_MAX];
	if (snprintf(payload, sizeof(payload), "%s/payload", directory) >= (int)sizeof(payload) ||
		snprintf(ready, sizeof(ready), "%s/ready", directory) >= (int)sizeof(ready)) return 1;
	for (int i = 0; i < 600 && kill(parent, 0) == 0; i++) usleep(100000);
	if (kill(parent, 0) == 0 || errno != ESRCH) return 1;
	if (lstat(installed, &original) != 0 || (uintmax_t)original.st_dev != strtoull(argv[4], NULL, 10) ||
		(uintmax_t)original.st_ino != strtoull(argv[5], NULL, 10)) return 1;
	if (exchange(installed, payload) == 0) {
		pid_t child = launch(&argv[7], base + 1);
		if (child > 0) {
			for (int i = 0; i < 2400; i++) {
				if (acknowledged(ready, version)) {
					execl("/bin/rm", "rm", "-rf", directory, (char *)NULL);
					return 1;
				}
				if (waitpid(child, NULL, WNOHANG) == child) break;
				if (i == 2399) return 1;
				usleep(250000);
			}
		}
		if (exchange(installed, payload) != 0) return 1;
	}
	if (launch(&argv[7], NULL) < 0) return 1;
	execl("/bin/rm", "rm", "-rf", directory, (char *)NULL);
	return 1;
}
