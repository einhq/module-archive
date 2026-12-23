# geocoder — looks up the places of pictures and of tracks' stays: the media pool's `geocode` and
# `track-places` jobs.
#
# They wait on Nominatim rather than on this machine, so they take none of the media worker's CPU
# budget. The public server is asked at its own pace whatever the concurrency
# (`@archive/location/geocode`); a server of the installation's own answers these as fast as they come.
echo geocoder: starting

pipeline-worker --pool "${POOLS_PATH:-/var/pools}/media" \
  --kind geocode \
  --kind track-places \
  --concurrency 4
