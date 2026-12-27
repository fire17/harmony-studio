// Lossless byte rANS codec. The low bytes are essentially uniform in both models.
// Only encode the high byte. Inputs are already validated binary32 / binary16.
#include <stdint.h>
#include <stddef.h>
#include <string.h>
#include <math.h>
#define TOT 16384
#define L (1u<<23)
size_t encode(const uint8_t *src, unsigned count, unsigned width, uint8_t *dest){
 uint32_t hist[256]={0},freq[256]={0},cdf[256]={0};
 for(unsigned i=0;i<count;i++)hist[src[(i+1)*width-1]]++;
 unsigned sum=0,best=0;
 for(unsigned i=0;i<256;i++){
  if(hist[i]>hist[best])best=i;
  unsigned n=((uint64_t)hist[i]*TOT+count/2)/count;
  if(hist[i]&&!n)n=1;
  freq[i]=n;sum+=n;
 }
 if(freq[best]+TOT<=sum)return 0;
 freq[best]+=TOT-sum;
 for(int i=0;i<256;i++){
  dest[2*i]=freq[i]&255;dest[2*i+1]=freq[i]>>8;
  if(i)cdf[i]=cdf[i-1]+freq[i-1];
 }
 uint8_t *low=dest+516;
 for(unsigned i=0;i<count;i++)
  for(unsigned k=0;k<width-1;k++)*low++=src[i*width+k];
 uint8_t *end=low;
 uint32_t x=L;
 for(unsigned i=count;i>0;i--){
  uint32_t s=src[i*width-1],f=freq[s];
  while(x>=((L>>14)<<8)*f){*end++=(uint8_t)x;x>>=8;}
  x=((x/f)<<14)+(x%f)+cdf[s];
 }
 for(int i=0;i<4;i++)dest[512+i]=x>>(8*i);
 return end-dest;
}
