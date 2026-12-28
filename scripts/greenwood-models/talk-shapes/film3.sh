set -o pipefail; cd "$HOME"/.cache/loar-talk-shapes; export TMPDIR=$PWD/tmp; mkdir -p tmp; I=gw-char-010-ranger-m_dressed
go(){ blender -b --factory-startup --python-exit-code 2 --python code/film.py -- $1 ranger/$2.glb ranger/old/${I}_talk_anims.glb ranger/qa voice/$3.wav voice/$3.json ranger/film_$2_$3 0 1 $3 > ranger/film_$2_$3.log 2>&1 || echo "FAIL $2 $3"; }
export -f go; export I;
for m in friendly angry worried; do echo "new before $m"; echo "act after $m"; done | xargs -P 3 -L 1 bash -c 'go $0 $1 $2'
grep -hE "FILM|Error" ranger/film_*_*.log
for d in ranger/film_*_*/; do ffmpeg -v error -xerror -framerate 24 -i $d%04d.png -f null - || { echo "damaged frames in $d"; exit 1; }; done; echo "all frames decode"
T(){ echo "drawtext=text='$1':x=20:y=$2:fontsize=$3:fontcolor=white:box=1:boxcolor=black@0.5:boxborderw=8"; }
for m in friendly angry worried; do ffmpeg -v error -y -framerate 24 -i ranger/film_before_$m/%04d.png -framerate 24 -i ranger/film_after_$m/%04d.png -i voice/$m.wav -filter_complex "[0]$(T BEFORE 20 34)[a];[1]$(T "NEW - $m" 20 34)[b];[a][b]hstack,tpad=stop_mode=clone:stop_duration=0.5[v];[2]apad=pad_dur=0.5[s]" -map "[v]" -map "[s]" -shortest -c:v libx264 -crf 17 -pix_fmt yuv420p -r 24 -c:a aac -ar 44100 -b:a 160k ranger/$m.mp4; echo "file '$m.mp4'"; done > ranger/list.txt
ffmpeg -v error -y -f concat -safe 0 -i ranger/list.txt -c copy ranger-face-acting.mp4
ffprobe -v error -show_entries stream=codec_name,duration -of csv ranger-face-acting.mp4
for m in friendly angry worried; do ffmpeg -v error -y -framerate 24 -i ranger/film_after_$m/%04d.png -vf "fps=6,scale=300:-1,tile=8x6" -frames:v 1 ranger/sheet_$m.jpg; done
