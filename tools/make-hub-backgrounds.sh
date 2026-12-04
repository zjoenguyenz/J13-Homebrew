#!/bin/bash
# Renders the J13 Welcome Hub backgrounds (original, generated): J13 Aurora and J13 Deep Blue,
# 1920x1080, 20 s seamless loops (every wave has a whole number of periods in 20 s), H.264.
# Copy the .mp4 + .jpg pairs to /data/wh-backgrounds/ on the PS5; Welcome Hub Bridge lists them
# under Change Background > From PlayStation. Needs ffmpeg 4.4+ (geq). ~4 min on 4 cores.
set -euo pipefail
cd "${1:-.}"
P_='2*PI*(T+OFF)/20'; U='(X/W)'; V='(Y/H)'
waves() { local P=${P_//OFF/$1}
  W1="sin(6*$U+2*sin(3*$V+$P)+$P)"; W2="sin(5*$V+3*$U*cos($P)-2*$P)"; W3="sin(8*($U+$V)+3*$P)"
  G="(0.5+0.5*($W1+$W2+$W3)/3)"; VIG="(1-1.2*(($U-0.5)*($U-0.5)+($V-0.5)*($V-0.5)))"
  R1="pow(0.5+0.5*sin(4*$U-3*$V+2*sin(2*$U+$P)+$P),14)"; R2="pow(0.5+0.5*sin(3*$U+5*$V+1.5*sin(3*$V-$P)-2*$P),18)"; }
render() { # name offset seconds geq-expression
  ffmpeg -hide_banner -loglevel error -y -f lavfi -i "color=c=black:s=480x270:r=30:d=$3,format=gbrp,geq=$4" \
    -vf "scale=1920:1080:flags=bicubic,gblur=sigma=5,noise=alls=3:allf=t,format=yuv420p" \
    -c:v libx264 -preset medium -crf 21 -g 60 -an "$1"; }
for off in 0 10; do waves $off
  render "aurora-$off.mp4" $off 10 "r='clip((12+70*$G*$G+60*$R2+20*$R1)*$VIG,0,240)':g='clip((16+50*$G*$G*$G+120*$R1+50*$R2)*$VIG,0,235)':b='clip((48+140*$G+90*$R1+80*$R2)*$VIG,0,250)'"
done
printf "file 'aurora-0.mp4'\nfile 'aurora-10.mp4'\n" > aurora.txt
ffmpeg -hide_banner -loglevel error -y -f concat -safe 0 -i aurora.txt -c copy -movflags +faststart j13-aurora.mp4
rm aurora-0.mp4 aurora-10.mp4 aurora.txt
waves 0
render j13-deep-blue.mp4 0 20 "r='(12+80*$G*$G+30*(0.5+0.5*$W3)*$V)*$VIG':g='(16+70*$G*$G*$G)*$VIG':b='(48+160*$G)*$VIG'"
for n in j13-aurora j13-deep-blue; do ffmpeg -hide_banner -loglevel error -y -ss 5 -i $n.mp4 -frames:v 1 -vf scale=640:360 -q:v 3 $n.jpg; done
ls -la j13-*.mp4 j13-*.jpg
