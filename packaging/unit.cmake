# Resolve the prefix at install time so cmake --install --prefix also works.
set(unit "${CMAKE_INSTALL_PREFIX}/share/systemd/user/plastictreed.service")
configure_file("${CMAKE_CURRENT_LIST_DIR}/plastictreed.service.in" "$ENV{DESTDIR}${unit}" @ONLY)
list(APPEND CMAKE_INSTALL_MANIFEST_FILES "${unit}")
