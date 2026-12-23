# geocoder — looks up the places of pictures and of tracks' stays: the media pool's `geocode-own`,
# `geocode` and `track-places` jobs.
#
# They wait on Nominatim rather than on this machine, so they take none of the media worker's CPU
# budget. The public server is asked at its own pace whatever the concurrency
# (`@archive/location/geocode`); a server of the installation's own answers as fast as it is asked.
#
# Two workers, so that lookups waiting minutes for the public server hold up none that the
# installation's own can answer: `geocode-own` never asks the public one, the other kinds may.
# The service starts over when either ends.
echo geocoder: starting

pool="${POOLS_PATH:-/var/pools}/media"

pipeline-worker --pool "$pool" --name geocoder-own --kind geocode-own --concurrency 4 &
pipeline-worker --pool "$pool" --kind geocode --kind track-places --concurrency 4 &
wait -n
exit 1
